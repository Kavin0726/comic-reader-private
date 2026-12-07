import { getSupabaseClient } from '../cloud/supabaseClient.ts';
import { loadBookFromFiles } from '../ingestion/bookLoader.ts';
import type {
  AuthUser,
  ComicBook,
  CustomVoiceProfile,
  ReaderSettings,
  SourceLink
} from '../types/domain.ts';
import { DEMO_BOOKS } from './demoBooks.ts';

const SETTINGS_STORAGE_KEY = 'panelflow.settings.v1';
const FAVORITES_STORAGE_KEY = 'panelflow.favorites.v1';
const PROGRESS_STORAGE_KEY = 'panelflow.progress.v1';
const SOURCE_LINKS_STORAGE_KEY = 'panelflow.source_links.v1';

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'system',
  directionOverride: 'auto',
  bubbleMode: 'dynamic',
  wordDelayMs: 35,
  typingSfxEnabled: true,
  voiceNarrationEnabled: false,
  language: 'en',
  flowAnimationsEnabled: true,
  tonalFilter: 'full'
};

interface CloudComicRow {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly format: string;
  readonly direction: ComicBook['direction'];
  readonly summary: string;
  readonly tags: string[];
  readonly page_count: number;
  readonly storage_path: string;
  readonly original_filename: string;
  readonly original_mime_type: string;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore restricted storage mode errors.
  }
}

function isCloudUser(user: AuthUser | null): user is AuthUser {
  return Boolean(user && user.provider !== 'demo' && getSupabaseClient());
}

/**
 * Manages Library state (`loaded / new books`, `fav`, `Summary`), ReaderSettings, SourceLinks,
 * Voice Profiles, and Supabase cloud sync (`comics`, `favorites`, `reading_progress`,
 * `reader_settings`, `source_links`, and private `comics` storage bucket).
 * Every public method accepts 0 or 1 parameter.
 */
export class LibraryStore {
  private books: ComicBook[] = [];
  private settings: ReaderSettings = { ...DEFAULT_SETTINGS };
  private voices: CustomVoiceProfile[] = [];
  private sourceLinks: SourceLink[] = [];
  private activeVoiceId: string | null = null;
  private activeBookId: string;
  private activeUser: AuthUser | null = null;

  constructor() {
    const savedSettings = readJson<Partial<ReaderSettings>>(
      SETTINGS_STORAGE_KEY,
      {}
    );
    this.settings = { ...DEFAULT_SETTINGS, ...savedSettings };
    this.sourceLinks = readJson<SourceLink[]>(SOURCE_LINKS_STORAGE_KEY, []);

    const favMap = readJson<Record<string, boolean>>(FAVORITES_STORAGE_KEY, {});
    const progressMap = readJson<Record<string, number>>(PROGRESS_STORAGE_KEY, {});

    this.books = DEMO_BOOKS.map((book) => ({
      ...book,
      isFavorite: favMap[book.id] ?? book.isFavorite,
      lastPanelStep: progressMap[book.id] ?? book.lastPanelStep
    }));
    this.activeBookId = this.books[0]?.id ?? '';
  }

  public setUserContext(user: AuthUser): void {
    this.activeUser = user;
  }

  public getBooks(): readonly ComicBook[] {
    return this.books;
  }

  public getFavoriteBooks(): readonly ComicBook[] {
    return this.books.filter((b) => b.isFavorite);
  }

  public getNewBooks(): readonly ComicBook[] {
    return this.books.filter((b) => b.isNew);
  }

  public getActiveBook(): ComicBook | null {
    return this.books.find((b) => b.id === this.activeBookId) ?? this.books[0] ?? null;
  }

  public selectBook(bookId: string): ComicBook | null {
    const found = this.books.find((b) => b.id === bookId);
    if (!found) return null;
    this.activeBookId = found.id;
    return found;
  }

  public addImportedBook(book: ComicBook): ComicBook {
    const withPath: ComicBook =
      isCloudUser(this.activeUser) && book.sourceFile
        ? {
            ...book,
            storagePath: `${this.activeUser.id}/${book.id}/${book.originalFilename ?? book.sourceFile.name}`
          }
        : book;

    this.books = [withPath, ...this.books.filter((b) => b.id !== withPath.id)];
    this.activeBookId = withPath.id;
    void this.uploadAndPersistBook(withPath);
    return withPath;
  }

  public async ensureBookLoaded(bookId: string): Promise<ComicBook | null> {
    const book = this.books.find((b) => b.id === bookId);
    if (!book) return null;
    if (book.pages.length > 0 || !book.storagePath || book.storagePath.startsWith('builtin://')) {
      return book;
    }

    const supabase = getSupabaseClient();
    if (!supabase) return book;

    const { data, error } = await supabase.storage
      .from('comics')
      .download(book.storagePath);
    if (error || !data) return book;

    const file = new File([data], book.originalFilename ?? `${book.title}.${book.format.toLowerCase()}`, {
      type: book.originalMimeType ?? data.type
    });
    const hydrated = await loadBookFromFiles({
      files: [file],
      direction: book.direction,
      bookId: book.id
    });
    const merged: ComicBook = {
      ...hydrated,
      isFavorite: book.isFavorite,
      lastPanelStep: book.lastPanelStep,
      storagePath: book.storagePath
    };
    this.books = this.books.map((b) => (b.id === book.id ? merged : b));
    return merged;
  }

  public toggleFavorite(bookId: string): boolean {
    let nextState = false;
    let targetBook: ComicBook | undefined;

    this.books = this.books.map((book) => {
      if (book.id !== bookId) return book;
      nextState = !book.isFavorite;
      targetBook = { ...book, isFavorite: nextState };
      return targetBook;
    });

    const favMap: Record<string, boolean> = {};
    for (const book of this.books) {
      favMap[book.id] = book.isFavorite;
    }
    writeJson(FAVORITES_STORAGE_KEY, favMap);

    if (targetBook && isCloudUser(this.activeUser)) {
      void this.persistFavoriteToCloud({ book: targetBook, isFavorite: nextState });
    }
    return nextState;
  }

  public saveProgress(input: { readonly bookId: string; readonly step: number }): void {
    let targetBook: ComicBook | undefined;
    this.books = this.books.map((book) => {
      if (book.id !== input.bookId) return book;
      targetBook = { ...book, lastPanelStep: input.step, isNew: false };
      return targetBook;
    });

    const progressMap = readJson<Record<string, number>>(PROGRESS_STORAGE_KEY, {});
    progressMap[input.bookId] = input.step;
    writeJson(PROGRESS_STORAGE_KEY, progressMap);

    if (targetBook && isCloudUser(this.activeUser)) {
      void this.persistProgressToCloud({ book: targetBook, step: input.step });
    }
  }

  public getSettings(): ReaderSettings {
    return this.settings;
  }

  public updateSettings(patch: Partial<ReaderSettings>): ReaderSettings {
    const clampedDelay =
      patch.wordDelayMs !== undefined
        ? Math.max(20, Math.min(50, patch.wordDelayMs))
        : this.settings.wordDelayMs;
    this.settings = {
      ...this.settings,
      ...patch,
      wordDelayMs: clampedDelay
    };
    writeJson(SETTINGS_STORAGE_KEY, this.settings);

    if (isCloudUser(this.activeUser)) {
      void this.persistSettingsToCloud(this.settings);
    }
    return this.settings;
  }

  public getSourceLinks(): readonly SourceLink[] {
    return this.sourceLinks;
  }

  public async addSourceLink(input: {
    readonly label: string;
    readonly sourceUrl: string;
  }): Promise<SourceLink> {
    const created: SourceLink = {
      id: crypto.randomUUID(),
      label: input.label.trim(),
      sourceUrl: input.sourceUrl.trim(),
      createdAtIso: new Date().toISOString()
    };

    this.sourceLinks = [created, ...this.sourceLinks];
    writeJson(SOURCE_LINKS_STORAGE_KEY, this.sourceLinks);

    const supabase = getSupabaseClient();
    if (supabase && isCloudUser(this.activeUser)) {
      await supabase.from('source_links').insert({
        id: created.id,
        user_id: this.activeUser.id,
        label: created.label,
        source_url: created.sourceUrl
      });
    }
    return created;
  }

  public async deleteSourceLink(id: string): Promise<void> {
    this.sourceLinks = this.sourceLinks.filter((item) => item.id !== id);
    writeJson(SOURCE_LINKS_STORAGE_KEY, this.sourceLinks);

    const supabase = getSupabaseClient();
    if (supabase && isCloudUser(this.activeUser)) {
      await supabase.from('source_links').delete().eq('id', id);
    }
  }

  public getVoices(): readonly CustomVoiceProfile[] {
    return this.voices;
  }

  public addVoiceProfile(profile: CustomVoiceProfile): CustomVoiceProfile {
    this.voices = [profile, ...this.voices];
    this.activeVoiceId = profile.id;
    return profile;
  }

  public selectVoiceProfile(voiceId: string | null): void {
    this.activeVoiceId = voiceId;
  }

  public getActiveVoiceProfile(): CustomVoiceProfile | null {
    if (!this.activeVoiceId) return null;
    return this.voices.find((v) => v.id === this.activeVoiceId) ?? null;
  }

  /**
   * Synchronizes user's private comics, favorites, reading progress, settings, and source links
   * from Supabase when authenticated (0 parameters).
   */
  public async syncFromCloud(): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase || !isCloudUser(this.activeUser)) return;

    const [comicsRes, favsRes, progressRes, settingsRes, linksRes] = await Promise.all([
      supabase.from('comics').select('*').order('updated_at', { ascending: false }),
      supabase.from('favorites').select('book_id, is_favorite'),
      supabase.from('reading_progress').select('book_id, last_panel_step'),
      supabase.from('reader_settings').select('settings').maybeSingle(),
      supabase.from('source_links').select('id, label, source_url, created_at').order('created_at', { ascending: false })
    ]);

    if (settingsRes.data?.settings) {
      this.settings = {
        ...DEFAULT_SETTINGS,
        ...(settingsRes.data.settings as Partial<ReaderSettings>)
      };
      writeJson(SETTINGS_STORAGE_KEY, this.settings);
    }

    const favMap = new Map<string, boolean>();
    for (const row of (favsRes.data ?? []) as { book_id: string; is_favorite: boolean }[]) {
      favMap.set(row.book_id, row.is_favorite);
    }

    const progressMap = new Map<string, number>();
    for (const row of (progressRes.data ?? []) as { book_id: string; last_panel_step: number }[]) {
      progressMap.set(row.book_id, row.last_panel_step);
    }

    const existingMap = new Map(this.books.map((b) => [b.id, b]));
    const cloudBooks: ComicBook[] = [];

    for (const row of (comicsRes.data ?? []) as CloudComicRow[]) {
      const localExisting = existingMap.get(row.id);
      if (localExisting) {
        cloudBooks.push({
          ...localExisting,
          isFavorite: favMap.get(row.id) ?? localExisting.isFavorite,
          lastPanelStep: progressMap.get(row.id) ?? localExisting.lastPanelStep,
          storagePath: row.storage_path
        });
        continue;
      }

      if (row.storage_path.startsWith('builtin://')) continue;

      cloudBooks.push({
        id: row.id,
        title: row.title,
        author: row.author,
        format: row.format,
        direction: row.direction,
        languages: ['en'],
        coverUrl: '',
        summary: row.summary,
        tags: row.tags,
        pageCount: row.page_count,
        isFavorite: favMap.get(row.id) ?? false,
        isNew: false,
        lastPanelStep: progressMap.get(row.id) ?? 0,
        pages: [],
        storagePath: row.storage_path,
        originalFilename: row.original_filename,
        originalMimeType: row.original_mime_type
      });
    }

    const mergedDemos = DEMO_BOOKS.map((demo) => ({
      ...demo,
      isFavorite: favMap.get(demo.id) ?? demo.isFavorite,
      lastPanelStep: progressMap.get(demo.id) ?? demo.lastPanelStep
    }));

    const seen = new Set(cloudBooks.map((b) => b.id));
    this.books = [...cloudBooks, ...mergedDemos.filter((d) => !seen.has(d.id))];

    if (linksRes.data) {
      this.sourceLinks = (
        linksRes.data as { id: string; label: string; source_url: string; created_at: string }[]
      ).map((row) => ({
        id: row.id,
        label: row.label,
        sourceUrl: row.source_url,
        createdAtIso: row.created_at
      }));
      writeJson(SOURCE_LINKS_STORAGE_KEY, this.sourceLinks);
    }
  }

  private async upsertComicRow(book: ComicBook): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase || !isCloudUser(this.activeUser)) return;

    await supabase.from('comics').upsert(
      {
        id: book.id,
        user_id: this.activeUser.id,
        title: book.title,
        author: book.author,
        format: book.format,
        direction: book.direction,
        summary: book.summary,
        tags: [...book.tags],
        page_count: book.pageCount,
        storage_path: book.storagePath ?? `builtin://${book.id}`,
        original_filename: book.originalFilename ?? `${book.id}.${book.format.toLowerCase()}`,
        original_mime_type: book.originalMimeType ?? 'application/octet-stream'
      },
      { onConflict: 'user_id,id' }
    );
  }

  private async uploadAndPersistBook(book: ComicBook): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase || !isCloudUser(this.activeUser)) return;

    try {
      if (book.sourceFile && book.storagePath) {
        await supabase.storage
          .from('comics')
          .upload(book.storagePath, book.sourceFile, {
            contentType: book.originalMimeType ?? 'application/octet-stream',
            upsert: true
          });
      }
      await this.upsertComicRow(book);
    } catch {
      // Offline-first fallback: book stays available locally even if cloud upload fails.
    }
  }

  private async persistFavoriteToCloud(input: {
    readonly book: ComicBook;
    readonly isFavorite: boolean;
  }): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase || !isCloudUser(this.activeUser)) return;
    await this.upsertComicRow(input.book);
    await supabase.from('favorites').upsert(
      {
        user_id: this.activeUser.id,
        book_id: input.book.id,
        is_favorite: input.isFavorite
      },
      { onConflict: 'user_id,book_id' }
    );
  }

  private async persistProgressToCloud(input: {
    readonly book: ComicBook;
    readonly step: number;
  }): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase || !isCloudUser(this.activeUser)) return;
    await this.upsertComicRow(input.book);
    await supabase.from('reading_progress').upsert(
      {
        user_id: this.activeUser.id,
        book_id: input.book.id,
        last_panel_step: input.step
      },
      { onConflict: 'user_id,book_id' }
    );
  }

  private async persistSettingsToCloud(settings: ReaderSettings): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase || !isCloudUser(this.activeUser)) return;
    await supabase.from('reader_settings').upsert(
      {
        user_id: this.activeUser.id,
        settings
      },
      { onConflict: 'user_id' }
    );
  }
}
