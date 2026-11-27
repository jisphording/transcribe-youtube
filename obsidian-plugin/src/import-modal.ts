import { App, Modal, Notice, TFile } from "obsidian";
import type YTObsidianPlugin from "./main";
import type { UpgradeTarget } from "./main";
import { detectSource, detectCollection, extractVideoId, extractAppleEpisodeId, cleanWebUrl, findExistingNote, MediaSource, CollectionSource } from "./url-utils";
import { processSSEStream, ManualPasteRequiredError } from "./sse-handler";
import { BatchPanel } from "./batch-panel";
import { enqueueItem, BatchOptions } from "./batch-api";

import { MODEL_HAIKU, MODEL_SONNET, MODEL_OPUS, CLAUDE_MODELS, OPENROUTER_MODELS, DEFAULT_OPENROUTER_MODEL, ANTIGRAVITY_MODELS, DEFAULT_ANTIGRAVITY_MODEL, CLAUDE_CLI_MODELS, DEFAULT_CLAUDE_CLI_MODEL, CLAUDE_CLI_HAIKU, CLAUDE_CLI_SONNET, CLAUDE_CLI_OPUS, isSubscriptionModel } from "./llm-models";

interface UpgradePrefill {
    url: string;
    upgrade?: UpgradeTarget;
    reason?: string;
}

const UPGRADE_BUTTON_TEXT = "Upgrade with transcript";

export class YouTubeImportModal extends Modal {
    plugin: YTObsidianPlugin;
    urlInput: HTMLInputElement;
    sourceBadgeEl: HTMLElement;
    importMode: "transcript" | "extended_summary" | "focus_topic" = "transcript";
    modeToggleBtns: HTMLButtonElement[] = [];
    focusTopicWrapper: HTMLElement;
    focusTopicInput: HTMLTextAreaElement;
    focusIncludeExtendedCheckbox: HTMLInputElement;
    modelSelect: HTMLSelectElement;
    localModelWrapper: HTMLElement;
    localModelSelect: HTMLSelectElement;
    localRefreshBtn: HTMLButtonElement;
    extractResourcesCheckbox: HTMLInputElement;
    podcastOptionsWrapper: HTMLElement;
    whisperLanguageInput: HTMLInputElement;
    manualPasteWrapper: HTMLElement;
    manualPasteReasonEl: HTMLElement;
    manualTextInput: HTMLTextAreaElement;
    statusEl: HTMLElement;
    detailEl: HTMLElement;
    progressWrapper: HTMLElement;
    progressBarOuter: HTMLElement;
    progressBarInner: HTMLElement;
    importBtn: HTMLButtonElement;
    cancelBtn: HTMLButtonElement;
    btnRow: HTMLElement;
    skipDuplicateCheck = false;
    detectedSource: MediaSource = null;
    detectedCollection: CollectionSource = null;
    batchPanel: BatchPanel;

    constructor(app: App, plugin: YTObsidianPlugin, private prefill?: UpgradePrefill) {
        super(app);
        this.plugin = plugin;
    }

    onOpen() {
        const { contentEl } = this;
        contentEl.addClass("yt-obsidian-modal");

        contentEl.createEl("h2", { text: "Import Media" });

        contentEl.createEl("p", {
            text: "Paste a YouTube, Apple Podcasts or web article URL. Videos and podcasts are transcribed; articles are summarized (text only — no images or linked pages are loaded).",
            cls: "yt-obsidian-description",
        });

        // URL Input
        const inputWrapper = contentEl.createDiv({ cls: "yt-obsidian-input-wrapper" });
        const urlLabelRow = inputWrapper.createDiv();
        urlLabelRow.style.display = "flex";
        urlLabelRow.style.alignItems = "center";
        urlLabelRow.style.justifyContent = "space-between";
        urlLabelRow.createEl("label", { text: "URL" });
        this.sourceBadgeEl = urlLabelRow.createEl("span", { text: "" });
        this.sourceBadgeEl.style.fontSize = "11px";
        this.sourceBadgeEl.style.padding = "2px 8px";
        this.sourceBadgeEl.style.borderRadius = "4px";
        this.sourceBadgeEl.style.color = "var(--text-on-accent)";

        this.urlInput = inputWrapper.createEl("input", {
            type: "text",
            placeholder: "https://www.youtube.com/watch?v=…, https://podcasts.apple.com/… or any article URL",
            cls: "yt-obsidian-url-input",
        });
        this.urlInput.style.width = "100%";
        this.urlInput.style.marginTop = "4px";
        this.urlInput.value = this.prefill?.url ?? "";

        this.urlInput.addEventListener("keydown", (e) => {
            if (e.key !== "Enter" || this.prefill || !this.importBtn.isConnected) return;
            if (this.detectedCollection) this.batchPanel.runPreview();
            else this.startImport();
        });
        this.urlInput.addEventListener("input", () => {
            if (this.prefill?.upgrade) this.extractResourcesCheckbox.checked = true;
            if (this.prefill || !this.importBtn.isConnected) this.setStatus("", "info");
            this.prefill = undefined;
            this.skipDuplicateCheck = false;
            this.btnRow.replaceChildren(this.cancelBtn, this.importBtn);
            this.setInputsDisabled(false);
            this.refreshSourceUI();
        });

        // Mode toggle: Transcript / Extended Summary / Focus
        const toggleWrapper = contentEl.createDiv({ cls: "yt-obsidian-toggle-wrapper" });
        toggleWrapper.style.marginTop = "12px";

        const toggleLabel = toggleWrapper.createEl("div", { text: "Output mode" });
        toggleLabel.style.fontSize = "12px";
        toggleLabel.style.color = "var(--text-muted)";
        toggleLabel.style.marginBottom = "6px";

        const toggleRow = toggleWrapper.createDiv({ cls: "yt-obsidian-toggle-row" });
        toggleRow.style.display = "flex";
        toggleRow.style.gap = "0";
        toggleRow.style.borderRadius = "6px";
        toggleRow.style.overflow = "hidden";
        toggleRow.style.border = "1px solid var(--background-modifier-border)";
        toggleRow.style.width = "fit-content";

        const modes: Array<{ value: "transcript" | "extended_summary" | "focus_topic"; label: string }> = [
            { value: "transcript", label: "Transcript" },
            { value: "extended_summary", label: "Extended Summary" },
            { value: "focus_topic", label: "Focus Topic" },
        ];

        this.modeToggleBtns = modes.map(({ value, label }) => {
            const btn = toggleRow.createEl("button", { text: label });
            btn.style.padding = "5px 14px";
            btn.style.fontSize = "13px";
            btn.style.border = "none";
            btn.style.cursor = "pointer";
            btn.style.borderRadius = "0";
            btn.style.transition = "background 0.15s, color 0.15s";
            const setActive = (active: boolean) => {
                btn.style.backgroundColor = active ? "var(--interactive-accent)" : "var(--background-primary)";
                btn.style.color = active ? "var(--text-on-accent)" : "var(--text-normal)";
            };
            setActive(value === this.importMode);
            btn.addEventListener("click", () => {
                this.importMode = value;
                this.modeToggleBtns.forEach((b, i) => {
                    const isActive = modes[i].value === value;
                    b.style.backgroundColor = isActive ? "var(--interactive-accent)" : "var(--background-primary)";
                    b.style.color = isActive ? "var(--text-on-accent)" : "var(--text-normal)";
                });
                this.focusTopicWrapper.style.display = value === "focus_topic" ? "block" : "none";
                const cli = this.plugin.settings.llmProvider === "claude-cli";
                if (!cli && this.plugin.settings.llmProvider !== "anthropic") return;
                if (value === "transcript") {
                    this.modelSelect.value = cli ? CLAUDE_CLI_HAIKU : MODEL_HAIKU;
                } else {
                    this.modelSelect.value = cli ? CLAUDE_CLI_SONNET : MODEL_SONNET;
                }
            });
            return btn;
        });

        // Focus topic input (shown only in focus_topic mode)
        this.focusTopicWrapper = toggleWrapper.createDiv({ cls: "yt-obsidian-focus-wrapper" });
        this.focusTopicWrapper.style.marginTop = "8px";
        this.focusTopicWrapper.style.display = "none";

        this.focusTopicInput = this.focusTopicWrapper.createEl("textarea", {
            placeholder: 'e.g. "Focus on the guest\'s views on marketing for junior designers"',
            cls: "yt-obsidian-focus-input",
        });
        this.focusTopicInput.style.width = "100%";
        this.focusTopicInput.style.minHeight = "56px";
        this.focusTopicInput.style.fontSize = "13px";
        this.focusTopicInput.style.resize = "vertical";
        this.focusTopicInput.style.boxSizing = "border-box";

        const focusExtendedRow = this.focusTopicWrapper.createDiv({ cls: "yt-obsidian-focus-extended-row" });
        focusExtendedRow.style.marginTop = "8px";
        focusExtendedRow.style.display = "flex";
        focusExtendedRow.style.alignItems = "center";
        focusExtendedRow.style.gap = "8px";

        this.focusIncludeExtendedCheckbox = focusExtendedRow.createEl("input", { type: "checkbox" });
        this.focusIncludeExtendedCheckbox.id = "yt-focus-include-extended";
        this.focusIncludeExtendedCheckbox.checked = false;
        this.focusIncludeExtendedCheckbox.addEventListener("change", () => {
            const cli = this.plugin.settings.llmProvider === "claude-cli";
            if (!cli && this.plugin.settings.llmProvider !== "anthropic") return;
            if (this.focusIncludeExtendedCheckbox.checked) {
                this.modelSelect.value = cli ? CLAUDE_CLI_OPUS : MODEL_OPUS;
            } else {
                this.modelSelect.value = cli ? CLAUDE_CLI_SONNET : MODEL_SONNET;
            }
        });

        const focusExtendedLabel = focusExtendedRow.createEl("label", {
            text: "Also include extended summary",
            attr: { for: "yt-focus-include-extended" },
        });
        focusExtendedLabel.style.fontSize = "13px";
        focusExtendedLabel.style.cursor = "pointer";

        // Model selection
        const modelWrapper = contentEl.createDiv({ cls: "yt-obsidian-model-wrapper" });
        modelWrapper.style.marginTop = "12px";
        modelWrapper.style.display = "flex";
        modelWrapper.style.alignItems = "center";
        modelWrapper.style.gap = "8px";
        modelWrapper.style.flexWrap = "wrap";

        modelWrapper.createEl("label", { text: "Model:" }).style.fontSize = "14px";

        this.modelSelect = modelWrapper.createEl("select", {
            cls: "dropdown",
        });
        const useOpenRouter = this.plugin.settings.llmProvider === "openrouter";
        const useAntigravity = this.plugin.settings.llmProvider === "antigravity";
        const useClaudeCli = this.plugin.settings.llmProvider === "claude-cli";
        const models = useOpenRouter ? OPENROUTER_MODELS : useAntigravity ? ANTIGRAVITY_MODELS : useClaudeCli ? CLAUDE_CLI_MODELS : CLAUDE_MODELS;
        for (const [value, text] of Object.entries(models)) {
            this.modelSelect.createEl("option", { text, value });
        }
        this.modelSelect.value = useOpenRouter
            ? (this.plugin.settings.openrouterModel in OPENROUTER_MODELS
                ? this.plugin.settings.openrouterModel : DEFAULT_OPENROUTER_MODEL)
            : useAntigravity ? (this.plugin.settings.antigravityModel in ANTIGRAVITY_MODELS ? this.plugin.settings.antigravityModel : DEFAULT_ANTIGRAVITY_MODEL)
            : useClaudeCli ? (this.plugin.settings.claudeCliModel in CLAUDE_CLI_MODELS ? this.plugin.settings.claudeCliModel : DEFAULT_CLAUDE_CLI_MODEL) : MODEL_HAIKU;
        this.modelSelect.addEventListener("change", async () => {
            if (useOpenRouter) {
                this.plugin.settings.openrouterModel = this.modelSelect.value;
                await this.plugin.saveSettings();
            } else if (useAntigravity) {
                this.plugin.settings.antigravityModel = this.modelSelect.value;
                await this.plugin.saveSettings();
            } else if (useClaudeCli) {
                this.plugin.settings.claudeCliModel = this.modelSelect.value;
                await this.plugin.saveSettings();
            }
        });

        // Local models (OpenAI-compatible server behind the backend) — shown only when available
        this.localModelWrapper = modelWrapper.createDiv();
        this.localModelWrapper.style.display = "none";
        this.localModelWrapper.style.alignItems = "center";
        this.localModelWrapper.style.gap = "8px";
        this.localModelWrapper.style.marginLeft = "8px";
        this.localModelWrapper.createEl("label", { text: "Local:" }).style.fontSize = "14px";
        this.localModelSelect = this.localModelWrapper.createEl("select", { cls: "dropdown" });
        this.localModelSelect.addEventListener("change", () => {
            this.modelSelect.disabled = !!this.localModelSelect.value;
            this.plugin.settings.localModel = this.localModelSelect.value;
            this.plugin.saveSettings();
        });
        this.localRefreshBtn = this.localModelWrapper.createEl("button", {
            text: this.prefill ? "Load local models" : "↻",
            attr: { "aria-label": "Load or refresh local models" },
        });
        this.localRefreshBtn.addEventListener("click", () => this.loadLocalModels());
        if (this.prefill) {
            this.localModelSelect.hidden = true;
            this.localModelWrapper.style.display = "flex";
        } else {
            this.loadLocalModels();
        }

        // Extract resources toggle
        const resourcesWrapper = contentEl.createDiv({ cls: "yt-obsidian-resources-wrapper" });
        resourcesWrapper.style.marginTop = "10px";
        resourcesWrapper.style.display = "flex";
        resourcesWrapper.style.alignItems = "center";
        resourcesWrapper.style.gap = "8px";

        this.extractResourcesCheckbox = resourcesWrapper.createEl("input", { type: "checkbox" });
        this.extractResourcesCheckbox.id = "yt-extract-resources";
        this.extractResourcesCheckbox.checked = !this.prefill?.upgrade;

        const resourcesLabel = resourcesWrapper.createEl("label", {
            text: "Extract mentioned products, tools & services",
            attr: { for: "yt-extract-resources" },
        });
        resourcesLabel.style.fontSize = "13px";
        resourcesLabel.style.cursor = "pointer";

        // Podcast-only options (hidden until a podcast URL is detected)
        this.podcastOptionsWrapper = contentEl.createDiv({ cls: "yt-obsidian-podcast-options" });
        this.podcastOptionsWrapper.style.marginTop = "10px";
        this.podcastOptionsWrapper.style.display = "none";
        this.podcastOptionsWrapper.style.alignItems = "center";
        this.podcastOptionsWrapper.style.gap = "8px";

        this.podcastOptionsWrapper.createEl("label", { text: "Whisper language:" }).style.fontSize = "13px";
        this.whisperLanguageInput = this.podcastOptionsWrapper.createEl("input", {
            type: "text",
            placeholder: "auto",
        });
        this.whisperLanguageInput.style.width = "80px";
        this.whisperLanguageInput.value = this.plugin.settings.whisperLanguage;
        const langHint = this.podcastOptionsWrapper.createEl("span", {
            text: "auto / en / de / fr …",
        });
        langHint.style.fontSize = "12px";
        langHint.style.color = "var(--text-muted)";

        // Manual paste fallback (shown when the site blocks automated access)
        this.manualPasteWrapper = contentEl.createDiv({ cls: "yt-obsidian-manual-paste" });
        this.manualPasteWrapper.style.marginTop = "12px";
        this.manualPasteWrapper.style.padding = "10px";
        this.manualPasteWrapper.style.border = "1px solid var(--background-modifier-border)";
        this.manualPasteWrapper.style.borderRadius = "6px";
        this.manualPasteWrapper.style.display = "none";

        this.manualPasteReasonEl = this.manualPasteWrapper.createDiv();
        this.manualPasteReasonEl.style.fontSize = "13px";
        this.manualPasteReasonEl.style.color = "var(--text-warning)";
        const pasteHelp = this.manualPasteWrapper.createEl("p", {
            text: "Open the page in your browser, select all (⌘A), copy (⌘C) and paste it here. Menus, comments and recommendations are cleaned up automatically.",
        });
        pasteHelp.style.fontSize = "12px";
        pasteHelp.style.color = "var(--text-muted)";
        pasteHelp.style.margin = "6px 0";

        const pasteBtnRow = this.manualPasteWrapper.createDiv();
        pasteBtnRow.style.display = "flex";
        pasteBtnRow.style.gap = "8px";
        pasteBtnRow.style.marginBottom = "6px";
        const openPageBtn = pasteBtnRow.createEl("button", { text: "Open page in browser" });
        openPageBtn.addEventListener("click", () => window.open(this.urlInput.value.trim()));
        const pasteBtn = pasteBtnRow.createEl("button", { text: "Paste from clipboard" });
        pasteBtn.addEventListener("click", async () => {
            try {
                this.manualTextInput.value = await navigator.clipboard.readText();
                this.updatePasteStats();
            } catch (e) {
                this.setStatus("⚠️ Could not read the clipboard — paste into the text field with ⌘V.", "warning");
            }
        });

        this.manualTextInput = this.manualPasteWrapper.createEl("textarea", {
            placeholder: "Paste the page text here…",
        });
        this.manualTextInput.style.width = "100%";
        this.manualTextInput.style.minHeight = "120px";
        this.manualTextInput.style.fontSize = "12px";
        this.manualTextInput.style.resize = "vertical";
        this.manualTextInput.style.boxSizing = "border-box";
        this.manualTextInput.addEventListener("input", () => this.updatePasteStats());

        // Batch import (channel / playlist / podcast show URLs)
        this.batchPanel = new BatchPanel(contentEl, this.app, this.plugin, {
            getUrl: () => this.urlInput.value.trim(),
            getOptions: () => this.collectOptions(this.detectedCollection),
            setStatus: (msg, type) => this.setStatus(msg, type),
            setBusy: (busy) => this.setInputsDisabled(busy),
            close: () => this.close(),
        });

        // Progress bar
        const progressWrapper = contentEl.createDiv({ cls: "yt-obsidian-progress-wrapper" });
        progressWrapper.style.marginTop = "12px";
        progressWrapper.style.display = "none";

        this.progressBarOuter = progressWrapper.createDiv({ cls: "yt-obsidian-progress-bar-outer" });
        this.progressBarOuter.style.height = "4px";
        this.progressBarOuter.style.borderRadius = "2px";
        this.progressBarOuter.style.backgroundColor = "var(--background-modifier-border)";
        this.progressBarOuter.style.overflow = "hidden";

        this.progressBarInner = this.progressBarOuter.createDiv({ cls: "yt-obsidian-progress-bar-inner" });
        this.progressBarInner.style.height = "100%";
        this.progressBarInner.style.width = "0%";
        this.progressBarInner.style.backgroundColor = "var(--interactive-accent)";
        this.progressBarInner.style.transition = "width 0.3s ease";

        this.progressWrapper = progressWrapper;

        // Status message
        this.statusEl = contentEl.createDiv({ cls: "yt-obsidian-status" });
        this.statusEl.style.minHeight = "24px";
        this.statusEl.style.marginTop = "8px";
        this.statusEl.style.fontSize = "13px";

        // Detail line (token counts, elapsed time)
        this.detailEl = contentEl.createDiv({ cls: "yt-obsidian-detail" });
        this.detailEl.style.fontSize = "11px";
        this.detailEl.style.color = "var(--text-muted)";
        this.detailEl.style.minHeight = "16px";

        // Buttons
        this.btnRow = contentEl.createDiv({ cls: "yt-obsidian-btn-row" });
        this.btnRow.style.display = "flex";
        this.btnRow.style.justifyContent = "flex-end";
        this.btnRow.style.gap = "8px";
        this.btnRow.style.marginTop = "16px";

        this.cancelBtn = this.btnRow.createEl("button", { text: "Cancel" });
        this.cancelBtn.addEventListener("click", () => this.close());

        this.importBtn = this.btnRow.createEl("button", {
            text: "Import",
            cls: "mod-cta",
        });
        this.importBtn.addEventListener("click", () => this.startImport(false, this.prefill?.upgrade));

        this.refreshSourceUI();
        this.setInputsDisabled(false);
        if (this.prefill?.upgrade) {
            this.setStatus(`Upgrade note: ${this.prefill.upgrade.path}`, "info");
        } else if (this.prefill?.reason) {
            this.setStatus(this.prefill.reason, "warning");
        }
        setTimeout(() => this.urlInput.focus(), 50);
    }

    showManualPaste(reason: string) {
        this.manualPasteReasonEl.setText(`${reason} You can paste the article text instead.`);
        this.manualPasteWrapper.style.display = "block";
        this.setStatus("📋 Paste the page text below, then click Import.", "warning");
        this.setDetail("");
        setTimeout(() => this.manualTextInput.focus(), 50);
    }

    hideManualPaste() {
        this.manualPasteWrapper.style.display = "none";
        this.manualTextInput.value = "";
    }

    isManualPasteActive(): boolean {
        return this.manualPasteWrapper.style.display !== "none";
    }

    updatePasteStats() {
        const words = this.manualTextInput.value.trim().split(/\s+/).filter(Boolean).length;
        this.setDetail(words ? `${words.toLocaleString()} words pasted (before cleanup)` : "");
    }

    refreshSourceUI() {
        if (this.manualPasteWrapper && this.isManualPasteActive()) this.hideManualPaste();
        const upgrade = this.prefill?.upgrade;
        this.detectedSource = upgrade?.source ?? detectSource(this.urlInput.value);
        this.detectedCollection = upgrade ? null : detectCollection(this.urlInput.value);
        this.batchPanel.reset();
        this.batchPanel.show(this.detectedCollection !== null);
        this.importBtn.style.display = this.detectedCollection ? "none" : "";
        if (this.detectedCollection) {
            const isShow = this.detectedCollection === "podcast";
            this.sourceBadgeEl.setText(isShow ? "Podcast show" : "Channel / Playlist");
            this.sourceBadgeEl.style.backgroundColor = isShow ? "var(--color-purple)" : "var(--color-red)";
            this.sourceBadgeEl.style.display = "";
            this.podcastOptionsWrapper.style.display = isShow ? "flex" : "none";
        } else if (this.detectedSource === "youtube") {
            this.sourceBadgeEl.setText("YouTube");
            this.sourceBadgeEl.style.backgroundColor = "var(--color-red)";
            this.sourceBadgeEl.style.display = "";
            this.podcastOptionsWrapper.style.display = "none";
        } else if (this.detectedSource === "podcast") {
            this.sourceBadgeEl.setText("Podcast");
            this.sourceBadgeEl.style.backgroundColor = "var(--color-purple)";
            this.sourceBadgeEl.style.display = "";
            this.podcastOptionsWrapper.style.display = "flex";
        } else if (this.detectedSource === "web") {
            this.sourceBadgeEl.setText("Article");
            this.sourceBadgeEl.style.backgroundColor = "var(--color-blue)";
            this.sourceBadgeEl.style.display = "";
            this.podcastOptionsWrapper.style.display = "none";
        } else {
            this.sourceBadgeEl.setText("");
            this.sourceBadgeEl.style.display = "none";
            this.podcastOptionsWrapper.style.display = "none";
        }
        this.importBtn.setText(this.prefill?.upgrade ? UPGRADE_BUTTON_TEXT
            : this.detectedSource === "web" ? "Import" : "Add to queue");
        // Articles have no transcript — the default mode is a plain summary.
        this.modeToggleBtns[0].setText(this.detectedSource === "web" ? "Summary" : "Transcript");
    }

    private showDuplicate(existing: TFile, upgrade?: UpgradeTarget) {
        const action = upgrade ? "Choose Upgrade with transcript to update it or Import anyway to create another note."
            : "Choose Import anyway to create another note.";
        this.setStatus(`⚠️ Already imported as "${existing.path}". ${action}`, "warning");
        this.btnRow.replaceChildren(this.cancelBtn);
        const goBtn = this.btnRow.createEl("button", { text: "Take me there", cls: upgrade ? "" : "mod-cta" });
        goBtn.addEventListener("click", async () => {
            await this.app.workspace.openLinkText(existing.path, "", false);
            this.close();
        });
        const importAgainBtn = this.btnRow.createEl("button", { text: "Import anyway" });
        importAgainBtn.addEventListener("click", () => this.startImport(true));
        if (upgrade) {
            const upgradeBtn = this.btnRow.createEl("button", { text: UPGRADE_BUTTON_TEXT, cls: "mod-cta" });
            upgradeBtn.addEventListener("click", () => this.startImport(false, upgrade));
        }
    }

    async startImport(allowDuplicate = false, upgrade?: UpgradeTarget) {
        if (this.importBtn.disabled) return;
        const url = upgrade?.url ?? this.urlInput.value.trim();
        if (!url) {
            this.setStatus("⚠️ Please enter a URL.", "warning");
            return;
        }

        const source = upgrade?.source ?? detectSource(url);
        if (source === null) {
            this.setStatus("⚠️ That doesn't look like a valid URL (it must start with http:// or https://).", "warning");
            return;
        }

        this.setInputsDisabled(true);
        let finished = false;
        try {
            if (!upgrade && !allowDuplicate && !this.skipDuplicateCheck) {
                const marker = source === "youtube" ? extractVideoId(url)
                    : source === "podcast" ? extractAppleEpisodeId(url) : `source: "${cleanWebUrl(url)}"`;
                const existing = marker && await findExistingNote(this.app, this.plugin.folderForSource(source), marker);
                if (existing) {
                    const target = source === "web" ? undefined
                        : await this.plugin.readUpgradeTarget(url, existing.path, "transcript").catch((err) => {
                            console.warn("Media to Obsidian: upgrade not offered for", existing.path, err);
                            return undefined;
                        });
                    this.showDuplicate(existing, target?.hasTranscript === false ? target : undefined);
                    return;
                }
            }

            if (!upgrade && this.importMode === "focus_topic" && !this.focusTopicInput.value.trim()) {
                this.setStatus("⚠️ Please enter a focus instruction.", "warning");
                return;
            }
            const manualText = source === "web" && this.isManualPasteActive() ? this.manualTextInput.value.trim() : "";
            if (source === "web" && this.isManualPasteActive() && !manualText) {
                this.setStatus("⚠️ Paste the page text first.", "warning");
                return;
            }

            this.skipDuplicateCheck = false;
            this.setStatus("⏳ Connecting to backend…", "info");
            const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
            if (source === "youtube" || source === "podcast") {
                const targets = this.plugin.batchTargets();
                if (!targets) throw new Error("Queued imports need the desktop app and a vault accessible to the backend.");
                await enqueueItem(apiUrl, {
                    url, options: this.collectOptions(source, !!upgrade),
                    vault_root: targets.vaultRoot, folders: targets.folders,
                    scan_roots: targets.scanRoots, allow_duplicate: allowDuplicate,
                    ...(upgrade && { upgrade_note: upgrade.path, upgrade_sha256: upgrade.sha256 }),
                });
                new Notice(upgrade ? "Transcript upgrade added to the import queue."
                    : "Added to import queue. It will start automatically when the worker is ready.");
                finished = true;
                this.close();
                await this.plugin.activateQueueView();
                return;
            }
            const body: Record<string, string | boolean> = { url, ...this.collectOptions(source) };
            if (manualText) {
                body.manual_text = manualText;
            }

            const response = await fetch(`${apiUrl}/process`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Accept: "text/event-stream",
                },
                body: JSON.stringify(body),
            });

            if (!response.ok) {
                const err = await response
                    .json()
                    .catch(() => ({ detail: response.statusText }));
                throw new Error(err.detail || `Server error ${response.status}`);
            }

            const result = await processSSEStream(response, {
                onProgress: (step, totalSteps, msg) => this.setProgress(step, totalSteps, msg),
                onDetail: (detail) => this.setDetail(detail),
            });

            const file = await this.plugin.createNote(result.filename, result.content, result.source);
            if (result.resources.length > 0) {
                await this.plugin.createResourceStubs(result.resources, file);
            }

            new Notice(`Created: ${file.path}`);
            this.progressBarInner.style.width = "100%";
            this.setStatus(`✓ Done! Note saved as "${file.path}"`, "success");
            this.setDetail(isSubscriptionModel(this.localModelSelect.value || this.modelSelect.value) ? "Subscription quota used (no per-request API-dollar charge)." : result.costUsd != null ? `Estimated cost: $${result.costUsd.toFixed(4)}` : "");

            await this.app.workspace.openLinkText(file.path, "", false);

            this.btnRow.empty();
            const closeBtn = this.btnRow.createEl("button", { text: "Ok", cls: "mod-cta" });
            closeBtn.addEventListener("click", () => this.close());
            finished = true;
        } catch (error) {
            if (error instanceof ManualPasteRequiredError) {
                this.showManualPaste(error.message);
                // The duplicate check already passed for this URL.
                this.skipDuplicateCheck = true;
            } else {
                console.error("[Media Obsidian]", error);
                this.setStatus(`❌ ${error.message}`, "error");
                this.setDetail("");
            }
            this.progressWrapper.style.display = "none";
        } finally {
            if (!finished) this.setInputsDisabled(false);
        }
    }

    async loadLocalModels() {
        type LocalModel = { id: string; name: string; status: "loaded" | "unloaded" | "switch" | "offline" };
        const suffix: Record<LocalModel["status"], string> = {
            loaded: " (loaded)",
            unloaded: " (not loaded — may not fit in RAM)",
            switch: " (switch in MLX Core first)",
            offline: " (MLX server not running)",
        };
        let models: LocalModel[] = [];
        try {
            const apiUrl = this.plugin.settings.apiUrl.replace(/\/$/, "");
            const resp = await fetch(`${apiUrl}/local-models`);
            if (resp.ok) models = (await resp.json()).models ?? [];
        } catch {
            // Backend not running — keep the dropdown hidden
        }
        const wanted = this.localModelSelect.value || this.plugin.settings.localModel;
        this.localModelSelect.empty();
        this.localModelSelect.createEl("option", { text: "— off (use cloud provider) —", value: "" });
        for (const m of models) {
            const opt = this.localModelSelect.createEl("option", { text: m.name + suffix[m.status], value: m.id });
            opt.disabled = m.status === "switch" || m.status === "offline";
        }
        const usable = models.some((m) => m.id === wanted && (m.status === "loaded" || m.status === "unloaded"));
        this.localModelSelect.value = usable ? wanted : "";
        this.modelSelect.disabled = !!this.importBtn?.disabled || !!this.localModelSelect.value;
        this.localModelSelect.hidden = models.length === 0;
        this.localRefreshBtn.setText(models.length ? "↻" : "Load local models");
        this.localModelWrapper.style.display = models.length || this.prefill ? "flex" : "none";
    }

    /** Output options shared by single imports and batches (a batch snapshots them). */
    collectOptions(source: MediaSource | CollectionSource, upgrade = false): BatchOptions {
        const opts: BatchOptions = {};
        if (source === "podcast") {
            opts.whisper_language = this.whisperLanguageInput.value.trim() || "auto";
        }
        if (upgrade) {
            opts.include_transcript = true;
        } else if (this.importMode === "extended_summary") {
            opts.extended_summary = true;
            opts.include_transcript = false;
        } else if (this.importMode === "focus_topic") {
            opts.focus_topic = this.focusTopicInput.value.trim();
            opts.include_transcript = false;
            if (this.focusIncludeExtendedCheckbox.checked) {
                opts.focus_include_extended = true;
            }
        }
        // Snapshot both fields so every output mode uses the chosen provider.
        const selected = this.localModelSelect.value || this.modelSelect.value;
        opts.model = selected;
        opts.extended_model = selected;
        if (!upgrade && this.extractResourcesCheckbox.checked) {
            opts.extract_resources = true;
        }
        return opts;
    }

    setInputsDisabled(disabled: boolean) {
        this.importBtn.disabled = disabled;
        this.urlInput.disabled = disabled;
        this.modeToggleBtns.forEach((b) => (b.disabled = disabled || !!this.prefill?.upgrade));
        this.modelSelect.disabled = disabled || !!this.localModelSelect.value;
        this.localModelSelect.disabled = disabled;
        this.localRefreshBtn.disabled = disabled;
        this.extractResourcesCheckbox.disabled = disabled || !!this.prefill?.upgrade;
        this.focusTopicInput.disabled = disabled;
        this.focusIncludeExtendedCheckbox.disabled = disabled;
        this.whisperLanguageInput.disabled = disabled;
        this.manualTextInput.disabled = disabled;
        this.btnRow.querySelectorAll("button").forEach((btn) => {
            if (btn !== this.cancelBtn) btn.disabled = disabled;
        });
    }

    setStatus(msg: string, type: "info" | "success" | "warning" | "error") {
        this.statusEl.setText(msg);
        this.statusEl.className = `yt-obsidian-status yt-obsidian-status--${type}`;
    }

    setProgress(step: number, totalSteps: number, msg: string) {
        this.progressWrapper.style.display = "block";
        const pct = Math.round((Math.max(step - 1, 0) / totalSteps) * 100);
        this.progressBarInner.style.width = `${pct}%`;
        this.statusEl.setText(msg);
        this.statusEl.className = "yt-obsidian-status yt-obsidian-status--info";
    }

    setDetail(detail: string) {
        this.detailEl.setText(detail);
    }

    onClose() {
        this.contentEl.empty();
    }
}
