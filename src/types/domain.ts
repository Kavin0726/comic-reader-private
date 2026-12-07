export type NavRoute = 'home' | 'library' | 'reader' | 'studio' | 'updates';

export type ReadingDirection = 'ltr' | 'rtl' | 'vertical';

export type BubbleKind = 'word' | 'thought' | 'emotional' | 'sfx';

export type BubbleEmotion =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'intense'
  | 'naughty'
  | 'whisper';

export type BubbleLoadingMode = 'static' | 'dynamic';

export type ThemePreference = 'system' | 'light' | 'dark';

export type TonalFilterMode = 'full' | 'noir' | 'screentone' | 'ligne-claire';

export type FormatCategory = 'archive' | 'ebook' | 'markup' | 'image';

export type SupportTier = 'native-client' | 'streaming-archive' | 'adapter-endpoint';

export interface FormatSpec {
  readonly ext: string;
  readonly label: string;
  readonly category: FormatCategory;
  readonly support: SupportTier;
  readonly mimeHints: readonly string[];
}

export interface NormalizedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface DetectedPanel {
  readonly id: string;
  readonly tierIndex: number;
  readonly orderIndex: number;
  readonly rect: NormalizedRect;
  readonly isSplash: boolean;
}

export interface DetectedCharacter {
  readonly id: string;
  readonly panelId: string;
  readonly label: string;
  readonly rect: NormalizedRect;
  readonly confidence: number;
}

export interface DetectedFontStyle {
  readonly fontFamily: string;
  readonly fontWeight: '400' | '700' | '900';
  readonly fontStyle: 'normal' | 'italic';
  readonly fontSizePx: number;
  readonly lineCount: number;
  readonly maxLineChars: number;
  readonly fillColor: string;
  readonly textColor: string;
}

export interface DetectedBubbleRegion {
  readonly id: string;
  readonly panelId: string;
  readonly kind: BubbleKind;
  readonly rect: NormalizedRect;
  readonly confidence: number;
  readonly extractedText?: string;
  readonly fontStyle?: DetectedFontStyle;
}

export interface GutterMetrics {
  readonly horizontalGutters: readonly number[];
  readonly verticalGutters: readonly number[];
  readonly tierCount: number;
}

export interface PanelAnalysisResult {
  readonly panels: readonly DetectedPanel[];
  readonly characters: readonly DetectedCharacter[];
  readonly detectedBubbles: readonly DetectedBubbleRegion[];
  readonly gutters: GutterMetrics;
  readonly isSplashPage: boolean;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
}

export interface BubbleItem {
  readonly id: string;
  readonly panelId: string;
  readonly kind: BubbleKind;
  readonly emotion?: BubbleEmotion;
  readonly speaker: string;
  readonly rect: NormalizedRect;
  readonly translations: Readonly<Record<string, string>>;
  readonly fontStyle?: DetectedFontStyle;
}

export interface ComicPage {
  readonly index: number;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly imageUrl?: string;
  readonly sanitizedHtml?: string;
  readonly loadImage?: () => Promise<string>;
  readonly presetPanels?: readonly DetectedPanel[];
  readonly presetCharacters?: readonly DetectedCharacter[];
  readonly bubbles: readonly BubbleItem[];
}

export interface ComicBook {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly format: string;
  readonly direction: ReadingDirection;
  readonly languages: readonly string[];
  readonly coverUrl: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly pageCount: number;
  readonly isFavorite: boolean;
  readonly isNew: boolean;
  readonly lastPanelStep: number;
  readonly pages: readonly ComicPage[];
  readonly storagePath?: string;
  readonly originalFilename?: string;
  readonly originalMimeType?: string;
  readonly sourceFile?: File;
  readonly releaseSource?: () => void;
}

export interface SourceLink {
  readonly id: string;
  readonly label: string;
  readonly sourceUrl: string;
  readonly createdAtIso: string;
}

export interface ReaderSettings {
  readonly theme: ThemePreference;
  readonly directionOverride: ReadingDirection | 'auto';
  readonly bubbleMode: BubbleLoadingMode;
  readonly wordDelayMs: number;
  readonly typingSfxEnabled: boolean;
  readonly voiceNarrationEnabled: boolean;
  readonly language: string;
  readonly flowAnimationsEnabled: boolean;
  readonly tonalFilter: TonalFilterMode;
}

export interface VoiceTerminologyData {
  readonly sampleDurationSec: number;
  readonly sampleRateHz: number;
  readonly noiseFloorDb: number;
  readonly snrGainDb: number;
  readonly fundamentalPitchHz: number;
  readonly spectralCentroidHz: number;
  readonly estimatedCadenceWpm: number;
  readonly timbreTags: readonly string[];
}

export interface CustomVoiceProfile {
  readonly id: string;
  readonly comicId?: string;
  readonly name: string;
  readonly characterTag: string;
  readonly emotion: BubbleEmotion;
  readonly sourceFileName: string;
  readonly cleanedPreviewUrl: string;
  readonly terminology: VoiceTerminologyData;
  readonly createdAtIso: string;
}

export interface AuthUser {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly provider: 'demo' | 'google' | 'oidc';
  readonly avatarInitials: string;
  readonly accessToken?: string;
}

export interface CameraTransform {
  readonly scale: number;
  readonly translateXPct: number;
  readonly translateYPct: number;
}
