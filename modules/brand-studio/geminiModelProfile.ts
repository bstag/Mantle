export interface GeminiModelProfile {
  strategy: string;
  image: string;
  /**
   * Ask the image model for an alpha channel instead of a white backdrop.
   * Only models that accept `imageConfig.background` support this
   * (Nano Banana 3 onward); older models reject the request.
   */
  imageBackground?: 'transparent';
}

/**
 * The single migration point for Gemini model identifiers. Callers select a
 * Mantle capability; only the Gemini adapter knows which model provides it.
 */
export const DEFAULT_GEMINI_MODEL_PROFILE: Readonly<GeminiModelProfile> = Object.freeze({
  strategy: 'gemini-4-hydrogen',
  image: 'gemini-nano-banana-3',
});

export interface StrategyCandidate {
  id: string;
  label: string;
  note: string;
  model: string;
}

export interface ImageCandidate {
  id: string;
  label: string;
  note: string;
  model: string;
  imageBackground?: 'transparent';
}

/** Models offered by the dev-only compare view, oldest first. */
export const STRATEGY_CANDIDATES: readonly StrategyCandidate[] = [
  { id: 'flash-3.7', label: 'Gemini 3.7 Flash', note: 'Previous default. Deprecated: Google routes it to 3.8 Flash.', model: 'gemini-3.7-flash' },
  { id: 'hydrogen-4', label: 'Gemini 4 Hydrogen', note: 'Mantle\'s default. Everyday tier, the Flash successor.', model: DEFAULT_GEMINI_MODEL_PROFILE.strategy },
  { id: 'neon-4', label: 'Gemini 4 Neon', note: 'Mid tier, about twice the price of Hydrogen.', model: 'gemini-4-neon' },
];

export const IMAGE_CANDIDATES: readonly ImageCandidate[] = [
  { id: 'pro-image-3', label: 'Nano Banana Pro', note: 'Previous default. White background.', model: 'gemini-3-pro-image' },
  { id: 'nb3-white', label: 'Nano Banana 3', note: 'Mantle\'s default. White background.', model: DEFAULT_GEMINI_MODEL_PROFILE.image },
  { id: 'nb3-alpha', label: 'Nano Banana 3, transparent', note: 'Requests a real alpha channel.', model: 'gemini-nano-banana-3', imageBackground: 'transparent' },
];
