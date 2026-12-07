import {
  inspectEmotionCoverage,
  playDerivedBubbleVoice,
  saveVoiceMetadataSnapshot,
  stopDerivedVoice
} from '../audio/derivedVoiceEngine.ts';
import {
  processParagraphMultiEmotionFile,
  processVoiceSampleFile
} from '../audio/voiceProcessor.ts';
import {
  getActiveUser,
  hydrateAuthSession,
  signInUser,
  signOutUser,
  subscribeAuthChanges
} from '../auth/authClient.ts';
import { getEnvConfig, isSupabaseConfigured } from '../config/env.ts';
import { extractDetectedBubblesWithOcr } from '../engine/bubbleOcr.ts';
import {
  BubbleStreamController,
  type BubbleRenderSnapshot
} from '../engine/bubbleRenderer.ts';
import {
  computePanelCameraTransform,
  orderPanelsForReadingFlow
} from '../engine/flowGraph.ts';
import { analyzeImagePanels } from '../engine/panelDetector.ts';
import { loadBookFromFiles } from '../ingestion/bookLoader.ts';
import {
  getSupportedAcceptString,
  SUPPORTED_FORMATS
} from '../ingestion/formatRegistry.ts';
import { LibraryStore } from '../library/libraryStore.ts';
import type {
  AuthUser,
  BubbleEmotion,
  BubbleItem,
  BubbleKind,
  ComicBook,
  ComicPage,
  DetectedCharacter,
  DetectedPanel,
  NavRoute,
  ReadingDirection,
  ThemePreference,
  TonalFilterMode
} from '../types/domain.ts';
import { safeSetHTML } from '../utils/sanitize.ts';
import { CRAFT_CATEGORIES } from './craftCatalog.ts';
import {
  applyThemePreference,
  getSystemThemeStatusLabel,
  watchThemeChanges
} from './themeManager.ts';

type LibraryFilter = 'all' | 'new' | 'fav';

const CRAFT_STORAGE_KEY = 'panelflow.craft.v1';
const TOTAL_CRAFT_ITEMS = CRAFT_CATEGORIES.reduce(
  (acc, cat) => acc + cat.items.length,
  0
);

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

function formatClock(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Main zine/editorial UI coordinator connecting the flip-wheel hero, 5s attitude intro,
 * lit apartment window clock, 2D vision overlays, highlighted in-page bubbles, Craft Studio,
 * and zero-AI-voice derived user emotion playback.
 */
export class AppController {
  private readonly store = new LibraryStore();
  private readonly bubbleStream = new BubbleStreamController();
  private user: AuthUser = getActiveUser();
  private currentRoute: NavRoute = 'home';
  private libraryFilter: LibraryFilter = 'all';
  private activePageIndex = 0;
  private activePanelIndex = 0;
  private overviewMode = false;
  private activePanels: DetectedPanel[] = [];
  private activeCharacters: readonly DetectedCharacter[] = [];
  private activeExtractedBubbles: readonly BubbleItem[] = [];
  private gutterSummaryText = '';
  private showVisionBoxes = true;
  private craftChecked = new Set<string>();

  private drumTimerId: number | undefined;
  private introTimerId: number | undefined;
  private windowTimerId: number | undefined;
  private drumIndex = 0;
  private introRemainingSec = 5;
  private siteElapsedSec = 0;

  private mediaRecorder: MediaRecorder | undefined;
  private recordedChunks: BlobPart[] = [];
  private micStream: MediaStream | undefined;
  private renderToken = 0;
  private ocrAbortController: AbortController | undefined;

  public mount(): void {
    this.store.setUserContext(this.user);
    this.loadCraftState();
    this.hydrateFormatShowcase();
    this.syncAuthUI();
    this.syncSettingsUI();
    this.renderBookGrids();
    this.renderSourceLinks();
    this.renderVoiceProfiles();
    this.renderCraftStudio();
    this.bindEvents();
    applyThemePreference(this.store.getSettings().theme);

    watchThemeChanges(() => {
      this.syncSettingsUI();
    });

    const firstBook = this.store.getActiveBook();
    if (firstBook) {
      this.activePanelIndex = firstBook.lastPanelStep;
    }

    this.startHeroDrum();
    this.startAttitudeIntro();
    this.startWindowAmbienceTimer();
    void this.initCloudSession();
  }

  private async initCloudSession(): Promise<void> {
    subscribeAuthChanges((user) => {
      void this.applyUserSession(user);
    });
    const hydrated = await hydrateAuthSession();
    await this.applyUserSession(hydrated);
  }

  private async applyUserSession(user: AuthUser): Promise<void> {
    this.user = user;
    this.store.setUserContext(user);
    this.syncAuthUI();

    if (user.provider !== 'demo') {
      await this.store.syncFromCloud();
      applyThemePreference(this.store.getSettings().theme);
      this.syncSettingsUI();
      this.renderBookGrids();
      this.renderSourceLinks();
    }
  }

  public navigate(route: NavRoute): void {
    if (this.currentRoute === route) return;
    stopDerivedVoice();
    this.bubbleStream.stop();

    const applyUpdate = () => {
      this.currentRoute = route;
      for (const section of document.querySelectorAll<HTMLElement>('.view-section')) {
        section.hidden = section.dataset.view !== route;
      }
      for (const tab of document.querySelectorAll<HTMLElement>('.nav-tab')) {
        tab.classList.toggle('is-active', tab.dataset.route === route);
      }
      if (route === 'reader') {
        void this.renderActiveReaderPage();
      }
    };

    const focusHeading = () => {
      byId<HTMLElement>(`heading-${route}`).focus();
    };

    if (!document.startViewTransition) {
      applyUpdate();
      focusHeading();
      return;
    }

    const transition = document.startViewTransition(() => {
      applyUpdate();
    });
    void transition.finished.finally(() => {
      focusHeading();
    });
  }

  private startHeroDrum(): void {
    if (this.drumTimerId !== undefined) {
      window.clearInterval(this.drumTimerId);
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const reel = byId<HTMLElement>('drum-reel');
    this.drumTimerId = window.setInterval(() => {
      this.drumIndex = (this.drumIndex + 1) % 5;
      reel.style.transform = `translateY(-${this.drumIndex * 1.05}em)`;
    }, 2200);
  }

  private startAttitudeIntro(): void {
    if (this.introTimerId !== undefined) {
      window.clearInterval(this.introTimerId);
    }
    const overlay = byId<HTMLElement>('attitude-intro');
    const countLabel = byId('vignette-book-count');
    const countdownLabel = byId('vignette-countdown');

    const total = this.store.getBooks().length;
    countLabel.textContent = `"YOU HAVE ${total} ISSUE${total === 1 ? '' : 'S'}. SHOW OFF?"`;
    this.introRemainingSec = 5;
    countdownLabel.textContent = 'VANISHES IN 5s';
    overlay.hidden = false;

    this.introTimerId = window.setInterval(() => {
      this.introRemainingSec -= 1;
      if (this.introRemainingSec <= 0) {
        this.dismissAttitudeIntro();
        return;
      }
      countdownLabel.textContent = `VANISHES IN ${this.introRemainingSec}s`;
    }, 1000);
  }

  private dismissAttitudeIntro(): void {
    if (this.introTimerId !== undefined) {
      window.clearInterval(this.introTimerId);
      this.introTimerId = undefined;
    }
    byId<HTMLElement>('attitude-intro').hidden = true;
  }

  private startWindowAmbienceTimer(): void {
    if (this.windowTimerId !== undefined) {
      window.clearInterval(this.windowTimerId);
    }
    const updateWindow = () => {
      const box = byId<HTMLElement>('window-ambience');
      const clock = byId('site-time-counter');
      const caption = byId('window-glow-label');
      const glow = Math.min(1, 0.18 + (this.siteElapsedSec / 180) * 0.82);
      box.style.setProperty('--glow-level', glow.toFixed(2));
      clock.textContent = formatClock(this.siteElapsedSec);
      caption.textContent = `NIGHT SHIFT: ${Math.round(glow * 100)}% LIT`;
    };
    updateWindow();
    this.windowTimerId = window.setInterval(() => {
      this.siteElapsedSec += 1;
      updateWindow();
    }, 1000);
  }

  private hydrateFormatShowcase(): void {
    const fileInput = byId<HTMLInputElement>('home-file-input');
    fileInput.accept = getSupportedAcceptString();

    const pills = byId<HTMLElement>('format-pills');
    const frag = document.createDocumentFragment();
    for (const spec of SUPPORTED_FORMATS) {
      const span = document.createElement('span');
      span.className = 'stamp-tag';
      span.textContent = spec.ext.toUpperCase();
      span.title = spec.label;
      frag.appendChild(span);
    }
    pills.replaceChildren(frag);
  }

  private bindEvents(): void {
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      const routeTrigger = target?.closest<HTMLElement>('[data-route]');
      if (routeTrigger?.dataset.route) {
        this.navigate(routeTrigger.dataset.route as NavRoute);
        return;
      }

      const filterTrigger = target?.closest<HTMLElement>('[data-lib-filter]');
      if (filterTrigger?.dataset.libFilter) {
        this.libraryFilter = filterTrigger.dataset.libFilter as LibraryFilter;
        for (const btn of document.querySelectorAll<HTMLElement>('[data-lib-filter]')) {
          btn.classList.toggle('is-active', btn === filterTrigger);
        }
        this.renderBookGrids();
        return;
      }

      const dockTab = target?.closest<HTMLElement>('[data-dock-tab]');
      if (dockTab?.dataset.dockTab) {
        const chosen = dockTab.dataset.dockTab;
        for (const btn of document.querySelectorAll<HTMLElement>('[data-dock-tab]')) {
          const isMatch = btn.dataset.dockTab === chosen;
          btn.classList.toggle('is-active', isMatch);
          btn.setAttribute('aria-selected', String(isMatch));
        }
        byId('dock-pane-context').hidden = chosen !== 'context';
        byId('dock-pane-bubbles').hidden = chosen !== 'bubbles';
      }
    });

    byId('btn-dismiss-intro').addEventListener('click', () => {
      this.dismissAttitudeIntro();
    });
    byId('btn-replay-intro').addEventListener('click', () => {
      this.startAttitudeIntro();
    });

    const fileInput = byId<HTMLInputElement>('home-file-input');
    fileInput.addEventListener('change', () => {
      const files = fileInput.files ? Array.from(fileInput.files) : [];
      if (files.length > 0) void this.handleFileImport(files);
      fileInput.value = '';
    });

    const dropZone = byId<HTMLElement>('home-drop-zone');
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('is-dragover');
    });
    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('is-dragover');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('is-dragover');
      const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (files.length > 0) void this.handleFileImport(files);
    });

    byId('btn-launch-demo').addEventListener('click', () => {
      this.openBookInReader(this.store.getBooks()[0]?.id ?? '');
    });

    byId('btn-prev-panel').addEventListener('click', () => this.stepPanel(-1));
    byId('btn-next-panel').addEventListener('click', () => this.stepPanel(1));
    byId('btn-prev-page').addEventListener('click', () => this.stepPage(-1));
    byId('btn-next-page').addEventListener('click', () => this.stepPage(1));
    byId('btn-toggle-overview').addEventListener('click', () => {
      this.overviewMode = !this.overviewMode;
      this.applyPanelFocus();
    });

    byId<HTMLInputElement>('toggle-vision-boxes').addEventListener('change', (e) => {
      this.showVisionBoxes = (e.target as HTMLInputElement).checked;
      this.renderVisionOverlays();
    });

    byId<HTMLSelectElement>('reader-tonal-filter').addEventListener('change', (e) => {
      const tonalFilter = (e.target as HTMLSelectElement).value as TonalFilterMode;
      this.store.updateSettings({ tonalFilter });
      this.syncSettingsUI();
    });

    byId('btn-pause-bubbles').addEventListener('click', () => {
      this.bubbleStream.togglePause();
    });
    byId('btn-reveal-bubbles').addEventListener('click', () => {
      this.bubbleStream.revealAll();
    });
    byId('btn-speak-panel').addEventListener('click', () => {
      void this.playActivePanelDerivedVoice();
    });

    byId('btn-reset-craft').addEventListener('click', () => {
      this.craftChecked.clear();
      this.saveCraftState();
      this.renderCraftStudio();
    });

    byId<HTMLSelectElement>('reader-lang-select').addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      this.store.updateSettings({ language: value });
      this.syncSettingsUI();
      this.startPanelBubbles();
    });

    byId<HTMLSelectElement>('reader-bubble-mode').addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as 'static' | 'dynamic';
      this.store.updateSettings({ bubbleMode: value });
      this.syncSettingsUI();
      this.startPanelBubbles();
    });

    byId('btn-record-mic').addEventListener('click', () => {
      void this.toggleMicRecording();
    });

    this.bindDialogsAndSettings();

    document.addEventListener('keydown', (e) => {
      if (this.currentRoute !== 'reader') return;
      if (document.querySelector('dialog[open]')) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

      if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault();
        this.stepPanel(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.stepPanel(-1);
      }
    });
  }

  private bindDialogsAndSettings(): void {
    for (const id of ['profile-dialog', 'settings-dialog', 'summary-dialog']) {
      const dlg = byId<HTMLDialogElement>(id);
      dlg.addEventListener('close', () => {
        dlg.returnValue = '';
      });
    }

    const profileDialog = byId<HTMLDialogElement>('profile-dialog');
    byId<HTMLFormElement>('profile-form').addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleProfileSubmit(profileDialog);
    });

    byId('btn-sign-out').addEventListener('click', () => {
      void this.handleSignOut(profileDialog);
    });

    byId<HTMLFormElement>('source-links-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const labelEl = byId<HTMLInputElement>('source-link-label');
      const urlEl = byId<HTMLInputElement>('source-link-url');
      void this.handleAddSourceLink({ labelEl, urlEl });
    });

    for (const btn of document.querySelectorAll<HTMLElement>('[data-theme-choice]')) {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.themeChoice as ThemePreference;
        this.store.updateSettings({ theme });
        applyThemePreference(theme);
        this.syncSettingsUI();
      });
    }

    byId<HTMLSelectElement>('setting-direction').addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as ReadingDirection | 'auto';
      this.store.updateSettings({ directionOverride: value });
      if (this.currentRoute === 'reader') void this.renderActiveReaderPage();
    });

    byId<HTMLSelectElement>('setting-bubble-mode').addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value as 'static' | 'dynamic';
      this.store.updateSettings({ bubbleMode: value });
      this.syncSettingsUI();
      if (this.currentRoute === 'reader') this.startPanelBubbles();
    });

    byId<HTMLInputElement>('setting-word-delay').addEventListener('input', (e) => {
      const ms = Number((e.target as HTMLInputElement).value);
      this.store.updateSettings({ wordDelayMs: ms });
      byId('word-delay-label').textContent = `${this.store.getSettings().wordDelayMs} ms`;
    });

    byId<HTMLInputElement>('setting-typing-sfx').addEventListener('change', (e) => {
      this.store.updateSettings({
        typingSfxEnabled: (e.target as HTMLInputElement).checked
      });
    });

    byId<HTMLInputElement>('setting-voice-narration').addEventListener('change', (e) => {
      this.store.updateSettings({
        voiceNarrationEnabled: (e.target as HTMLInputElement).checked
      });
    });

    byId<HTMLInputElement>('setting-flow-animations').addEventListener('change', (e) => {
      this.store.updateSettings({
        flowAnimationsEnabled: (e.target as HTMLInputElement).checked
      });
      this.applyPanelFocus();
    });

    byId<HTMLFormElement>('voice-upload-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fileInput = byId<HTMLInputElement>('voice-file-input');
      const file = fileInput.files?.[0];
      if (!file) return;
      const characterTag = byId<HTMLInputElement>('voice-character-tag').value;
      const emotionOrMode = byId<HTMLSelectElement>('voice-emotion-tag').value;
      void this.handleVoiceUpload({ file, characterTag, emotionOrMode });
      fileInput.value = '';
    });
  }

  private async toggleMicRecording(): Promise<void> {
    const btn = byId<HTMLButtonElement>('btn-record-mic');
    const status = byId('mic-record-status');

    if (this.mediaRecorder && this.mediaRecorder.state === 'recording') {
      this.mediaRecorder.stop();
      btn.textContent = '● RECORD MIC';
      status.textContent = 'Processing recorded sample...';
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      status.textContent = 'Mic recording unavailable in this browser — upload an audio file below.';
      return;
    }

    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.recordedChunks = [];
      this.mediaRecorder = new MediaRecorder(this.micStream);
      this.mediaRecorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) this.recordedChunks.push(ev.data);
      };
      this.mediaRecorder.onstop = () => {
        const mimeType = this.mediaRecorder?.mimeType || 'audio/webm';
        const blob = new Blob(this.recordedChunks, { type: mimeType });
        const characterTag = byId<HTMLInputElement>('voice-character-tag').value;
        const emotionOrMode = byId<HTMLSelectElement>('voice-emotion-tag').value;
        const file = new File([blob], `mic-${emotionOrMode}-${Date.now()}.webm`, { type: mimeType });

        for (const track of this.micStream?.getTracks() ?? []) {
          track.stop();
        }
        this.micStream = undefined;
        void this.handleVoiceUpload({ file, characterTag, emotionOrMode }).then(() => {
          status.textContent =
            emotionOrMode === 'paragraph'
              ? 'Segmented paragraph emotions from mic'
              : `Cached "${emotionOrMode}" from mic`;
        });
      };

      this.mediaRecorder.start();
      btn.textContent = '■ STOP & SAVE';
      status.textContent = 'Recording... click STOP when done';
    } catch (err) {
      status.textContent =
        err instanceof Error ? err.message : 'Microphone permission denied.';
    }
  }

  private async handleFileImport(files: readonly File[]): Promise<void> {
    const status = byId('import-status');
    status.textContent = `Pre-processing ${files[0]?.name ?? 'file'}...`;
    try {
      const book = await loadBookFromFiles({ files });
      this.store.addImportedBook(book);
      this.renderBookGrids();
      status.textContent = `Loaded "${book.title}" (${book.pageCount} page${book.pageCount === 1 ? '' : 's'}).`;
      this.openBookInReader(book.id);
    } catch (err) {
      status.textContent =
        err instanceof Error ? err.message : 'Unable to load the selected file.';
    }
  }

  private async handleVoiceUpload(input: {
    readonly file: File;
    readonly characterTag: string;
    readonly emotionOrMode: string;
  }): Promise<void> {
    const list = byId('voice-profiles-list');
    const loadingNote = document.createElement('p');
    loadingNote.className = 'mono-muted';
    loadingNote.textContent =
      input.emotionOrMode === 'paragraph'
        ? 'Splitting single paragraph into emotion segments & removing noise...'
        : `Stripping background noise & caching "${input.emotionOrMode}" sample...`;
    list.prepend(loadingNote);

    try {
      const activeComicId = this.store.getActiveBook()?.id;
      if (input.emotionOrMode === 'paragraph') {
        const profiles = await processParagraphMultiEmotionFile({
          file: input.file,
          characterTag: input.characterTag,
          comicId: activeComicId
        });
        for (const prof of profiles) {
          this.store.addVoiceProfile(prof);
        }
      } else {
        const profile = await processVoiceSampleFile({
          file: input.file,
          characterTag: input.characterTag,
          emotion: input.emotionOrMode as BubbleEmotion,
          comicId: activeComicId
        });
        this.store.addVoiceProfile(profile);
      }
      saveVoiceMetadataSnapshot(this.store.getVoices());
      this.renderVoiceProfiles();
      this.renderEmotionCoverage();
    } catch (err) {
      loadingNote.textContent =
        err instanceof Error ? err.message : 'Could not decode audio file.';
    }
  }

  private async handleProfileSubmit(dialog: HTMLDialogElement): Promise<void> {
    const errEl = byId('auth-error-msg');
    errEl.textContent = '';
    try {
      const displayName = byId<HTMLInputElement>('input-profile-name').value;
      const email = byId<HTMLInputElement>('input-profile-email').value;
      const nextUser = await signInUser({ displayName, email });
      await this.applyUserSession(nextUser);
      dialog.close();
    } catch (err) {
      errEl.textContent =
        err instanceof Error ? err.message : 'Unable to start sign-in flow.';
    }
  }

  private async handleSignOut(dialog: HTMLDialogElement): Promise<void> {
    const guest = await signOutUser();
    await this.applyUserSession(guest);
    dialog.close();
  }

  private async handleAddSourceLink(input: {
    readonly labelEl: HTMLInputElement;
    readonly urlEl: HTMLInputElement;
  }): Promise<void> {
    const label = input.labelEl.value.trim();
    const rawUrl = input.urlEl.value.trim();
    if (!label || !rawUrl) return;

    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return;
      }
      await this.store.addSourceLink({ label, sourceUrl: parsed.href });
      input.labelEl.value = '';
      input.urlEl.value = '';
      this.renderSourceLinks();
    } catch {
      // Invalid URL ignored by native validation as well.
    }
  }

  private renderSourceLinks(): void {
    const list = byId('source-links-list');
    const links = this.store.getSourceLinks();
    if (links.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'mono-muted';
      empty.textContent = 'No saved source references yet.';
      list.replaceChildren(empty);
      return;
    }

    const items = links.map((link) => {
      const li = document.createElement('li');
      li.className = 'source-link-row';

      const anchor = document.createElement('a');
      anchor.href = link.sourceUrl;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.textContent = `${link.label} (${link.sourceUrl})`;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'ink-btn small-btn';
      delBtn.textContent = 'REMOVE';
      delBtn.addEventListener('click', () => {
        void this.store.deleteSourceLink(link.id).then(() => {
          this.renderSourceLinks();
        });
      });

      li.append(anchor, delBtn);
      return li;
    });

    list.replaceChildren(...items);
  }

  private syncAuthUI(): void {
    const cfg = getEnvConfig();
    const cloudGoogleReady = isSupabaseConfigured() && cfg.authProvider === 'google';

    byId('nav-avatar').textContent = this.user.avatarInitials;
    byId('nav-username').textContent = this.user.displayName;
    byId('modal-avatar').textContent = this.user.avatarInitials;
    byId('modal-user-name').textContent = this.user.displayName;
    byId('modal-user-email').textContent = this.user.email;
    byId('modal-auth-provider').textContent =
      cloudGoogleReady && this.user.provider !== 'demo'
        ? `Provider: ${this.user.provider} (Supabase Cloud)`
        : `Provider: ${this.user.provider}`;
    byId<HTMLInputElement>('input-profile-name').value = this.user.displayName;
    byId<HTMLInputElement>('input-profile-email').value = this.user.email;
    byId('btn-profile-submit').textContent =
      cloudGoogleReady && this.user.provider === 'demo'
        ? 'CONTINUE WITH GOOGLE'
        : cloudGoogleReady
          ? 'RECONNECT GOOGLE'
          : 'SAVE / CONNECT';
  }

  private syncSettingsUI(): void {
    const s = this.store.getSettings();
    byId('theme-system-btn').textContent = getSystemThemeStatusLabel();

    for (const btn of document.querySelectorAll<HTMLElement>('[data-theme-choice]')) {
      btn.classList.toggle('is-active', btn.dataset.themeChoice === s.theme);
    }

    byId<HTMLSelectElement>('setting-direction').value = s.directionOverride;
    byId<HTMLSelectElement>('setting-bubble-mode').value = s.bubbleMode;
    byId<HTMLSelectElement>('reader-bubble-mode').value = s.bubbleMode;
    byId<HTMLSelectElement>('reader-tonal-filter').value = s.tonalFilter;
    byId('stage-canvas').dataset.tonal = s.tonalFilter;
    byId<HTMLInputElement>('setting-word-delay').value = String(s.wordDelayMs);
    byId('word-delay-label').textContent = `${s.wordDelayMs} ms`;
    byId<HTMLInputElement>('setting-typing-sfx').checked = s.typingSfxEnabled;
    byId<HTMLInputElement>('setting-voice-narration').checked = s.voiceNarrationEnabled;
    byId<HTMLInputElement>('setting-flow-animations').checked = s.flowAnimationsEnabled;
  }

  private renderBookGrids(): void {
    const books = this.store.getBooks();
    this.renderTapedStack(books.slice(0, 2));
    this.renderGridInto({ container: byId('home-featured-grid'), books });

    const filtered =
      this.libraryFilter === 'fav'
        ? this.store.getFavoriteBooks()
        : this.libraryFilter === 'new'
          ? this.store.getNewBooks()
          : books;

    this.renderGridInto({ container: byId('library-grid'), books: filtered });
  }

  private renderTapedStack(books: readonly ComicBook[]): void {
    const stack = byId('taped-preview-stack');
    const items = books
      .filter((b) => Boolean(b.coverUrl))
      .map((book) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'taped-cover';
        card.title = `Open ${book.title}`;

        const img = document.createElement('img');
        img.src = book.coverUrl;
        img.alt = `${book.title} preview`;

        const label = document.createElement('span');
        label.textContent = book.title;

        card.append(img, label);
        card.addEventListener('click', () => this.openBookInReader(book.id));
        return card;
      });
    stack.replaceChildren(...items);
  }

  private renderGridInto(input: {
    readonly container: HTMLElement;
    readonly books: readonly ComicBook[];
  }): void {
    const frag = document.createDocumentFragment();
    if (input.books.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'mono-muted';
      empty.textContent = 'No issues match this filter yet.';
      frag.appendChild(empty);
      input.container.replaceChildren(frag);
      return;
    }

    for (const book of input.books) {
      const card = document.createElement('article');
      card.className = 'book-card';

      if (book.coverUrl) {
        const wrap = document.createElement('div');
        wrap.className = 'book-cover-wrap';

        const img = document.createElement('img');
        img.className = 'book-cover';
        img.src = book.coverUrl;
        img.alt = `${book.title} cover`;
        img.loading = 'lazy';

        const tag = document.createElement('span');
        tag.className = 'cover-corner-tag';
        tag.textContent = `${book.format} · ${book.direction.toUpperCase()}`;

        wrap.append(img, tag);
        card.appendChild(wrap);
      }

      const meta = document.createElement('div');
      meta.className = 'book-meta';
      const title = document.createElement('h3');
      title.textContent = book.title;
      const sub = document.createElement('p');
      sub.className = 'mono-muted';
      sub.textContent = `${book.author} · ${book.pageCount}P · ${book.languages.join('/')}`;
      meta.append(title, sub);
      card.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'book-actions';

      const readBtn = document.createElement('button');
      readBtn.type = 'button';
      readBtn.className = 'ink-btn vermilion-fill small-btn';
      readBtn.textContent = 'READ →';
      readBtn.addEventListener('click', () => this.openBookInReader(book.id));

      const favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'ink-btn small-btn';
      favBtn.textContent = book.isFavorite ? '★ SAVED' : '☆ SAVE';
      favBtn.addEventListener('click', () => {
        this.store.toggleFavorite(book.id);
        this.renderBookGrids();
      });

      const sumBtn = document.createElement('button');
      sumBtn.type = 'button';
      sumBtn.className = 'ink-btn small-btn';
      sumBtn.textContent = 'INFO';
      sumBtn.addEventListener('click', () => this.openSummaryDialog(book));

      actions.append(readBtn, favBtn, sumBtn);
      card.appendChild(actions);
      frag.appendChild(card);
    }

    input.container.replaceChildren(frag);
  }

  private openSummaryDialog(book: ComicBook): void {
    const dialog = byId<HTMLDialogElement>('summary-dialog');
    const body = byId('summary-dialog-body');

    const title = document.createElement('h2');
    title.textContent = book.title;
    const summary = document.createElement('p');
    summary.textContent = book.summary;
    const details = document.createElement('p');
    details.className = 'mono-muted';
    details.textContent = `Format: ${book.format} | Flow: ${book.direction.toUpperCase()} | Pages: ${book.pageCount} | Languages: ${book.languages.join(', ')}`;

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'ink-btn vermilion-fill';
    openBtn.textContent = 'OPEN IN READER →';
    openBtn.addEventListener('click', () => {
      dialog.close();
      this.openBookInReader(book.id);
    });

    body.replaceChildren(title, summary, details, openBtn);
    dialog.showModal();
  }

  private openBookInReader(bookId: string): void {
    void this.openBookInReaderAsync(bookId);
  }

  private async openBookInReaderAsync(bookId: string): Promise<void> {
    await this.store.ensureBookLoaded(bookId);
    const book = this.store.selectBook(bookId);
    if (!book) return;
    this.activePageIndex = 0;
    this.activePanelIndex = 0;
    this.overviewMode = false;
    this.navigate('reader');
  }

  private resolveDirection(book: ComicBook): ReadingDirection {
    const override = this.store.getSettings().directionOverride;
    return override === 'auto' ? book.direction : override;
  }

  private async renderActiveReaderPage(): Promise<void> {
    const book = this.store.getActiveBook();
    if (!book) return;
    const page: ComicPage | undefined = book.pages[this.activePageIndex];
    if (!page) return;

    const myToken = ++this.renderToken;
    this.ocrAbortController?.abort();
    this.ocrAbortController = new AbortController();
    const signal = this.ocrAbortController.signal;
    this.bubbleStream.stop();

    const direction = this.resolveDirection(book);
    byId('heading-reader').textContent = `${book.title} — ${page.title}`;
    byId('reader-format-badge').textContent = book.format;
    byId('reader-direction-badge').textContent = direction.toUpperCase();
    byId('page-counter').textContent = `PAGE ${this.activePageIndex + 1} / ${book.pageCount}`;
    this.renderEmotionCoverage();

    const langSelect = byId<HTMLSelectElement>('reader-lang-select');
    const langOptions = book.languages.map((lang) => {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = lang.toUpperCase();
      return opt;
    });
    langSelect.replaceChildren(...langOptions);
    const activeLang = this.store.getSettings().language;
    langSelect.value = book.languages.includes(activeLang)
      ? activeLang
      : (book.languages[0] ?? 'en');

    const imgEl = byId<HTMLImageElement>('reader-page-image');
    const htmlSurface = byId<HTMLElement>('reader-html-surface');

    if (page.sanitizedHtml && !page.imageUrl && !page.loadImage) {
      imgEl.hidden = true;
      htmlSurface.hidden = false;
      await safeSetHTML({ element: htmlSurface, html: page.sanitizedHtml });
      this.activePanels = [
        {
          id: 'p0',
          tierIndex: 0,
          orderIndex: 0,
          rect: { x: 0, y: 0, w: 1, h: 1 },
          isSplash: true
        }
      ];
      this.activeCharacters = [];
      this.activeExtractedBubbles = [];
      this.gutterSummaryText = 'Sanitized markup view · 1 flow container';
      byId('reader-splash-badge').hidden = true;
      this.applyPanelFocus();
      return;
    }

    htmlSurface.hidden = true;
    imgEl.hidden = false;
    const src = page.imageUrl ?? (page.loadImage ? await page.loadImage() : '');
    if (myToken !== this.renderToken) return;
    if (src) {
      await new Promise<void>((resolve) => {
        imgEl.onload = () => resolve();
        imgEl.onerror = () => resolve();
        imgEl.src = src;
      });
    }
    if (myToken !== this.renderToken) return;

    this.activeExtractedBubbles = [];
    if (page.presetPanels && page.presetPanels.length > 0) {
      this.activePanels = orderPanelsForReadingFlow({
        panels: page.presetPanels,
        direction
      });
      this.activeCharacters = page.presetCharacters ?? [];
      const isSplash =
        this.activePanels.length === 1 && (this.activePanels[0]?.isSplash ?? false);
      byId('reader-splash-badge').hidden = !isSplash;
      this.gutterSummaryText = `${this.activePanels.length} panel(s), ${page.bubbles.length} bubble(s) · ${direction.toUpperCase()}`;
    } else {
      const analysis = await analyzeImagePanels({ image: imgEl, direction });
      if (myToken !== this.renderToken) return;
      this.activePanels = orderPanelsForReadingFlow({
        panels: analysis.panels,
        direction
      });
      this.activeCharacters = analysis.characters;
      byId('reader-splash-badge').hidden = !analysis.isSplashPage;

      if (page.bubbles.length === 0) {
        const ocrBubbles = await extractDetectedBubblesWithOcr({
          image: imgEl,
          panels: this.activePanels,
          detectedBubbles: analysis.detectedBubbles,
          signal
        });
        if (myToken !== this.renderToken) return;
        this.activeExtractedBubbles =
          ocrBubbles.length > 0
            ? ocrBubbles
            : analysis.detectedBubbles.map((b) => ({
                id: b.id,
                panelId: b.panelId,
                kind: b.kind,
                emotion: 'neutral',
                speaker: b.kind === 'sfx' ? 'SFX' : 'Bubble',
                rect: b.rect,
                translations: { en: '[Speech Bubble]' }
              }));
      }

      const totalBubbles =
        page.bubbles.length > 0 ? page.bubbles.length : this.activeExtractedBubbles.length;
      this.gutterSummaryText = `${this.activePanels.length} panel(s), ${totalBubbles} bubble(s) detected (${direction.toUpperCase()})`;
      this.renderEmotionCoverage();
    }

    if (this.activePanelIndex >= this.activePanels.length) {
      this.activePanelIndex = 0;
    }
    this.applyPanelFocus();
  }

  private getActivePageBubbles(): readonly BubbleItem[] {
    const book = this.store.getActiveBook();
    const page = book?.pages[this.activePageIndex];
    if (!page) return [];
    return page.bubbles.length > 0 ? page.bubbles : this.activeExtractedBubbles;
  }

  private renderVisionOverlays(): void {
    const panelOverlay = byId('panel-overlay-layer');
    const charOverlay = byId('character-overlay-layer');
    // Strictly avoid highlighting characters/figures inside the Reader canvas
    charOverlay.replaceChildren();

    const boxes = this.activePanels.map((panel, idx) => {
      const box = document.createElement('div');
      box.className = 'panel-box';
      if (!this.overviewMode && idx === this.activePanelIndex) {
        box.classList.add('is-active');
      } else if (this.showVisionBoxes) {
        box.style.borderColor = 'rgba(255, 59, 29, 0.35)';
      }
      box.style.left = `${panel.rect.x * 100}%`;
      box.style.top = `${panel.rect.y * 100}%`;
      box.style.width = `${panel.rect.w * 100}%`;
      box.style.height = `${panel.rect.h * 100}%`;
      return box;
    });
    panelOverlay.replaceChildren(...boxes);
  }

  private applyPanelFocus(): void {
    const panels = this.activePanels;
    const active = panels[this.activePanelIndex];
    const total = Math.max(1, panels.length);

    byId('panel-counter').textContent = this.overviewMode
      ? `FULL PAGE (${total} PANELS)`
      : `PANEL ${this.activePanelIndex + 1} / ${total}`;
    byId('btn-toggle-overview').textContent = this.overviewMode ? 'FIT PANEL' : 'FULL PAGE';
    byId('gutter-meta').textContent = this.gutterSummaryText;

    this.renderVisionOverlays();

    const viewport = byId('stage-viewport');
    const canvas = byId('stage-canvas');
    const imgEl = byId<HTMLImageElement>('reader-page-image');
    canvas.dataset.tonal = this.store.getSettings().tonalFilter;
    canvas.classList.toggle(
      'is-animated',
      this.store.getSettings().flowAnimationsEnabled
    );

    const viewW = Math.max(240, viewport.clientWidth - 12);
    const viewH = Math.max(240, viewport.clientHeight - 12);

    if (imgEl.hidden) {
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${viewH}px`;
      canvas.style.transform = 'translate(0px, 0px)';
    } else {
      const natW = Math.max(1, imgEl.naturalWidth || imgEl.width || 800);
      const natH = Math.max(1, imgEl.naturalHeight || imgEl.height || 1100);
      const fitScale = Math.min(viewW / natW, viewH / natH);
      const baseW = natW * fitScale;
      const baseH = natH * fitScale;

      if (this.overviewMode || !active) {
        canvas.style.width = `${Math.round(baseW)}px`;
        canvas.style.height = `${Math.round(baseH)}px`;
        canvas.style.transform = 'translate(0px, 0px)';
      } else {
        const tx = computePanelCameraTransform({
          rect: active.rect,
          viewportWidth: viewW,
          viewportHeight: viewH,
          canvasWidth: baseW,
          canvasHeight: baseH,
          maxScale: 2.0
        });
        const scaledW = Math.round(baseW * tx.scale);
        const scaledH = Math.round(baseH * tx.scale);
        const centerX = active.rect.x + active.rect.w / 2;
        const centerY = active.rect.y + active.rect.h / 2;
        const shiftX = Math.round((0.5 - centerX) * scaledW);
        const shiftY = Math.round((0.5 - centerY) * scaledH);

        // Native layout resize avoids Chromium GPU scale-upsampling blur on ink art
        canvas.style.width = `${scaledW}px`;
        canvas.style.height = `${scaledH}px`;
        canvas.style.transform =
          tx.scale <= 1.01 ? 'translate(0px, 0px)' : `translate(${shiftX}px, ${shiftY}px)`;
      }
    }

    const book = this.store.getActiveBook();
    if (book) {
      this.store.saveProgress({ bookId: book.id, step: this.activePanelIndex });
    }

    this.renderActiveContext();
    this.startPanelBubbles();
  }

  private renderActiveContext(): void {
    const book = this.store.getActiveBook();
    const overviewEl = byId('context-comic-summary');
    const panelEl = byId('context-panel-summary');
    const mapEl = byId('context-character-dialogues');

    if (!book) {
      overviewEl.textContent = '';
      panelEl.textContent = '';
      mapEl.replaceChildren();
      return;
    }

    const page = book.pages[this.activePageIndex];
    const activePanel = this.activePanels[this.activePanelIndex];
    const pageBubbles = this.getActivePageBubbles();
    const panelBubbles = activePanel
      ? pageBubbles.filter((b) => (this.overviewMode ? true : b.panelId === activePanel.id))
      : [];

    overviewEl.textContent = `${book.summary} (${book.format} · ${this.resolveDirection(book).toUpperCase()} · ${page?.title ?? 'Page'})`;

    if (panelBubbles.length === 0) {
      panelEl.textContent = `Panel ${this.activePanelIndex + 1} / ${Math.max(1, this.activePanels.length)} — Silent visual beat (no spoken text inside frame).`;
      mapEl.replaceChildren();
      return;
    }

    const emotions = Array.from(new Set(panelBubbles.map((b) => b.emotion ?? 'neutral')));
    panelEl.textContent = `Panel ${this.activePanelIndex + 1} / ${Math.max(1, this.activePanels.length)} · Mood: ${emotions.join(', ')} · ${panelBubbles.length} speech/caption beat(s).`;

    // Model-1 local character-to-dialogue grouping for Context summary display
    const panelChars = this.activeCharacters.filter(
      (c) => !activePanel || c.panelId === activePanel.id
    );
    const grouped = new Map<string, string[]>();
    for (const b of panelBubbles) {
      const txt = (b.translations['en'] ?? Object.values(b.translations)[0] ?? '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;

      let speaker = b.speaker;
      if (b.kind !== 'sfx' && panelChars.length > 0 && speaker === 'Dialogue') {
        const bx = b.rect.x + b.rect.w / 2;
        const by = b.rect.y + b.rect.h / 2;
        let bestChar = panelChars[0]!;
        let bestDist = Infinity;
        for (const ch of panelChars) {
          const d = Math.hypot(ch.rect.x + ch.rect.w / 2 - bx, ch.rect.y + ch.rect.h * 0.2 - by);
          if (d < bestDist) {
            bestDist = d;
            bestChar = ch;
          }
        }
        speaker = bestChar.label;
      }
      const list = grouped.get(speaker) ?? [];
      list.push(txt);
      grouped.set(speaker, list);
    }

    const nodes = Array.from(grouped.entries()).map(([speaker, lines]) => {
      const div = document.createElement('div');
      div.className = 'dialogue-map-item';
      const strong = document.createElement('strong');
      strong.textContent = `${speaker}: `;
      const span = document.createElement('span');
      span.textContent = lines.join(' / ');
      div.append(strong, span);
      return div;
    });
    mapEl.replaceChildren(...nodes);
  }

  private startPanelBubbles(): void {
    const book = this.store.getActiveBook();
    const page = book?.pages[this.activePageIndex];
    const activePanel = this.activePanels[this.activePanelIndex];
    if (!book || !page || !activePanel) return;

    const settings = this.store.getSettings();
    const allPageBubbles = this.getActivePageBubbles();
    const panelBubbles = allPageBubbles.filter((b) =>
      this.overviewMode ? true : b.panelId === activePanel.id
    );
    const language = byId<HTMLSelectElement>('reader-lang-select').value || settings.language;

    this.bubbleStream.start({
      bubbles: panelBubbles,
      language,
      mode: settings.bubbleMode,
      wordDelayMs: settings.wordDelayMs,
      typingSfxEnabled: settings.typingSfxEnabled,
      unit: settings.bubbleMode === 'dynamic' ? 'letter' : 'word',
      onUpdate: (snapshot) => this.renderBubbleSnapshot(snapshot)
    });

    if (settings.voiceNarrationEnabled && panelBubbles.length > 0) {
      void this.playActivePanelDerivedVoice();
    }
  }

  private renderBubbleSnapshot(snapshot: BubbleRenderSnapshot): void {
    const feed = byId('bubble-feed');
    const stageOverlay = byId('bubble-overlay-layer');
    const pauseBtn = byId<HTMLButtonElement>('btn-pause-bubbles');
    const settings = this.store.getSettings();
    const book = this.store.getActiveBook();
    const page = book?.pages[this.activePageIndex];
    const isOcrPage = Boolean(page && page.bubbles.length === 0);

    pauseBtn.textContent = snapshot.isPaused ? 'RESUME' : 'PAUSE';
    pauseBtn.disabled = snapshot.isComplete;

    if (snapshot.lines.length === 0) {
      stageOverlay.replaceChildren();
      const empty = document.createElement('p');
      empty.className = 'mono-muted';
      empty.textContent = 'No text bubbles detected in this panel (silent visual beat).';
      feed.replaceChildren(empty);
      return;
    }

    const stageCanvasEl = byId('stage-canvas');
    const canvasW = Math.max(120, stageCanvasEl.clientWidth || 380);
    const canvasH = Math.max(120, stageCanvasEl.clientHeight || 580);

    const inPageNodes = snapshot.lines.map((line) => {
      const bubbleBtn = document.createElement('button');
      bubbleBtn.type = 'button';
      bubbleBtn.className = 'inpage-bubble';
      if (line.isActive) bubbleBtn.classList.add('is-highlighted');
      const hasStarted = !isOcrPage || settings.bubbleMode === 'static' || line.visibleText.length > 0;
      bubbleBtn.dataset.started = String(hasStarted);
      bubbleBtn.dataset.kind = line.kind;
      bubbleBtn.dataset.emotion = line.emotion;
      bubbleBtn.dataset.mode = settings.bubbleMode;
      bubbleBtn.dataset.ocr = String(isOcrPage);
      bubbleBtn.style.left = `${line.rect.x * 100}%`;
      bubbleBtn.style.top = `${line.rect.y * 100}%`;
      bubbleBtn.style.width = `${line.rect.w * 100}%`;
      bubbleBtn.style.height = `${line.rect.h * 100}%`;
      bubbleBtn.title = `${line.speaker} [${line.emotion}] — click to play user voice`;

      const boxW = Math.max(20, line.rect.w * canvasW);
      const boxH = Math.max(14, line.rect.h * canvasH);
      const linesCount = Math.max(1, line.fontStyle?.lineCount ?? 2);
      const maxChars = Math.max(4, line.fontStyle?.maxLineChars ?? 12);
      const fitPx = Math.max(
        4.5,
        Math.min((boxH * 0.76) / linesCount, (boxW * 1.48) / maxChars, 14)
      );

      if (line.fontStyle) {
        bubbleBtn.style.setProperty('--bubble-fill', line.fontStyle.fillColor);
        bubbleBtn.style.setProperty('--bubble-ink', line.fontStyle.textColor);
        bubbleBtn.style.fontFamily = line.fontStyle.fontFamily;
        bubbleBtn.style.fontWeight = line.fontStyle.fontWeight;
        bubbleBtn.style.fontStyle = line.fontStyle.fontStyle;
      }
      bubbleBtn.style.fontSize = `${fitPx.toFixed(1)}px`;

      if (!isOcrPage) {
        const meta = document.createElement('span');
        meta.className = 'inpage-bubble-meta';
        meta.textContent = `${line.speaker} · ${line.emotion}`;
        bubbleBtn.appendChild(meta);
      }

      const body = document.createElement('span');
      body.textContent = line.visibleText || (isOcrPage ? '' : '…');
      bubbleBtn.appendChild(body);

      bubbleBtn.addEventListener('click', () => {
        void this.playDerivedLine({
          text: line.fullText,
          kind: line.kind,
          emotion: line.emotion,
          speaker: line.speaker
        });
      });
      return bubbleBtn;
    });
    stageOverlay.replaceChildren(...inPageNodes);

    const cards = snapshot.lines.map((line) => {
      const card = document.createElement('div');
      card.className = 'bubble-card';
      if (line.isActive) card.classList.add('is-highlighted');
      card.dataset.kind = line.kind;

      const header = document.createElement('div');
      header.className = 'bubble-speaker';
      const who = document.createElement('span');
      const fontDesc = line.fontStyle
        ? ` · ${line.fontStyle.fontWeight} ${line.fontStyle.fontStyle} ${line.fontStyle.fontSizePx}px`
        : '';
      who.textContent = `${line.speaker} [${line.emotion}]${fontDesc}`;
      const kind = document.createElement('span');
      kind.textContent = line.kind.toUpperCase();
      header.append(who, kind);

      const text = document.createElement('p');
      text.textContent = line.visibleText || '…';
      if (line.fontStyle) {
        text.style.fontFamily = line.fontStyle.fontFamily;
        text.style.fontWeight = line.fontStyle.fontWeight;
        text.style.fontStyle = line.fontStyle.fontStyle;
      }

      card.append(header, text);
      return card;
    });

    feed.replaceChildren(...cards);
  }

  private renderEmotionCoverage(): void {
    const box = byId('emotion-coverage-box');
    const book = this.store.getActiveBook();
    if (!book) {
      box.textContent = '';
      return;
    }
    const effectiveBook: ComicBook =
      this.activeExtractedBubbles.length > 0
        ? {
            ...book,
            pages: book.pages.map((p, idx) =>
              idx === this.activePageIndex
                ? { ...p, bubbles: this.activeExtractedBubbles }
                : p
            )
          }
        : book;
    const cov = inspectEmotionCoverage({
      book: effectiveBook,
      profiles: this.store.getVoices()
    });
    const cachedText = cov.cached.length > 0 ? cov.cached.join(', ') : 'none yet';
    const missingText = cov.missing.length > 0 ? cov.missing.join(', ') : 'all covered!';
    box.textContent = `EMOTION SAMPLES — Reused: ${cachedText} | Need sample: ${missingText}`;
  }

  private async playDerivedLine(input: {
    readonly text: string;
    readonly kind: BubbleKind;
    readonly emotion: BubbleEmotion;
    readonly speaker: string;
  }): Promise<void> {
    const result = await playDerivedBubbleVoice({
      text: input.text,
      kind: input.kind,
      emotion: input.emotion,
      speaker: input.speaker,
      comicId: this.store.getActiveBook()?.id,
      profiles: this.store.getVoices(),
      activeProfile: this.store.getActiveVoiceProfile()
    });
    byId('gutter-meta').textContent = result.message;
  }

  private async playActivePanelDerivedVoice(): Promise<void> {
    const book = this.store.getActiveBook();
    const page = book?.pages[this.activePageIndex];
    const activePanel = this.activePanels[this.activePanelIndex];
    if (!book || !page || !activePanel) return;

    const language = byId<HTMLSelectElement>('reader-lang-select').value || 'en';
    const matching = this.getActivePageBubbles().filter((b) =>
      this.overviewMode ? true : b.panelId === activePanel.id
    );
    if (matching.length === 0) return;

    const lead = matching[0]!;
    const combined = matching
      .map(
        (b) =>
          b.translations[language] ??
          b.translations['en'] ??
          Object.values(b.translations)[0] ??
          ''
      )
      .filter(Boolean)
      .join(' ');

    await this.playDerivedLine({
      text: combined,
      kind: lead.kind,
      emotion: lead.emotion ?? 'neutral',
      speaker: lead.speaker
    });
  }

  private stepPanel(delta: number): void {
    const book = this.store.getActiveBook();
    if (!book) return;
    this.overviewMode = false;

    const next = this.activePanelIndex + delta;
    if (next >= 0 && next < this.activePanels.length) {
      this.activePanelIndex = next;
      this.applyPanelFocus();
      return;
    }

    if (next >= this.activePanels.length && this.activePageIndex + 1 < book.pageCount) {
      this.activePageIndex++;
      this.activePanelIndex = 0;
      void this.renderActiveReaderPage();
    } else if (next < 0 && this.activePageIndex > 0) {
      this.activePageIndex--;
      this.activePanelIndex = 0;
      void this.renderActiveReaderPage();
    }
  }

  private stepPage(delta: number): void {
    const book = this.store.getActiveBook();
    if (!book) return;
    const nextPage = Math.max(0, Math.min(book.pageCount - 1, this.activePageIndex + delta));
    if (nextPage === this.activePageIndex) return;
    this.activePageIndex = nextPage;
    this.activePanelIndex = 0;
    void this.renderActiveReaderPage();
  }

  private renderVoiceProfiles(): void {
    const list = byId('voice-profiles-list');
    const voices = this.store.getVoices();
    const activeId = this.store.getActiveVoiceProfile()?.id ?? null;

    if (voices.length === 0) {
      const hint = document.createElement('p');
      hint.className = 'mono-muted';
      hint.textContent =
        'No user emotion samples recorded yet. Record once per emotion to reuse across all issues.';
      list.replaceChildren(hint);
      return;
    }

    const cards = voices.map((voice) => {
      const card = document.createElement('div');
      card.className = 'voice-card';

      const title = document.createElement('strong');
      title.textContent = `${voice.name} — ${voice.characterTag} [${voice.emotion.toUpperCase()}]`;

      const stats = document.createElement('p');
      stats.className = 'mono-muted';
      const t = voice.terminology;
      stats.textContent = `Pitch: ${t.fundamentalPitchHz} Hz · Centroid: ${t.spectralCentroidHz} Hz · Cadence: ${t.estimatedCadenceWpm} WPM · Cleaned +${t.snrGainDb} dB · ${t.timbreTags.join(', ')}`;

      const audio = document.createElement('audio');
      audio.controls = true;
      audio.src = voice.cleanedPreviewUrl;

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className =
        voice.id === activeId ? 'ink-btn vermilion-fill small-btn' : 'ink-btn small-btn';
      selectBtn.textContent =
        voice.id === activeId ? 'ACTIVE FALLBACK SAMPLE' : 'SET AS FALLBACK SAMPLE';
      selectBtn.addEventListener('click', () => {
        this.store.selectVoiceProfile(voice.id);
        this.renderVoiceProfiles();
      });

      card.append(title, stats, audio, selectBtn);
      return card;
    });

    list.replaceChildren(...cards);
  }

  private loadCraftState(): void {
    try {
      const raw = localStorage.getItem(CRAFT_STORAGE_KEY);
      if (raw) {
        const arr = JSON.parse(raw) as string[];
        this.craftChecked = new Set(arr);
      }
    } catch {
      this.craftChecked = new Set();
    }
  }

  private saveCraftState(): void {
    try {
      localStorage.setItem(
        CRAFT_STORAGE_KEY,
        JSON.stringify(Array.from(this.craftChecked))
      );
    } catch {
      // Ignore storage quota issues.
    }
  }

  private renderCraftStudio(): void {
    const grid = byId('craft-studio-grid');
    byId('craft-progress-badge').textContent =
      `${this.craftChecked.size} / ${TOTAL_CRAFT_ITEMS} EXPLORED`;

    const cards = CRAFT_CATEGORIES.map((category) => {
      const card = document.createElement('article');
      card.className = 'zine-card';

      const heading = document.createElement('h2');
      heading.textContent = category.title;
      card.appendChild(heading);

      const list = document.createElement('ul');
      list.className = 'craft-list';

      for (const item of category.items) {
        const key = `${category.id}:${item}`;
        const li = document.createElement('li');
        const label = document.createElement('label');
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = this.craftChecked.has(key);
        cb.addEventListener('change', () => {
          if (cb.checked) this.craftChecked.add(key);
          else this.craftChecked.delete(key);
          this.saveCraftState();
          byId('craft-progress-badge').textContent =
            `${this.craftChecked.size} / ${TOTAL_CRAFT_ITEMS} EXPLORED`;
        });
        const span = document.createElement('span');
        span.textContent = item;
        label.append(cb, span);
        li.appendChild(label);
        list.appendChild(li);
      }

      card.appendChild(list);
      return card;
    });

    grid.replaceChildren(...cards);
  }
}
