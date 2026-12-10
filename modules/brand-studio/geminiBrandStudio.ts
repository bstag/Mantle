import { GoogleGenAI, Type } from '@google/genai';
import { BrandIdentity, Color, ImageSize, LogoResult, LogoVariation, ThemeColors } from '../../types';
import {
  BrandDraft,
  BrandStudio,
  BrandStudioError,
  GenerateBrandRequest,
  LogoDetail,
  LogoStyle,
  VariationKind,
  VariationOptions,
  RefineLogoRequest,
  RegenerateLogoRequest,
} from './BrandStudio';
import { DEFAULT_GEMINI_MODEL_PROFILE, GeminiModelProfile } from './geminiModelProfile';

const HEX_FORMAT = 'Six-digit hex colour with a leading #, for example #1E7A6D';

// Gemini 4 models intermittently drop the leading #, and requireHex repairs it.
// A schema `pattern` was tried here: the API accepts it but does not enforce
// it, and Neon began answering with the literal word "invalid" while it was set.
const HEX_SCHEMA = { type: Type.STRING, description: HEX_FORMAT };

export const identitySchema = {
  type: Type.OBJECT,
  properties: {
    tagline: { type: Type.STRING },
    brandVoice: { type: Type.STRING },
    colors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          hex: HEX_SCHEMA,
          name: { type: Type.STRING },
          usage: { type: Type.STRING },
          detailedUsage: { type: Type.STRING },
          contrastInfo: { type: Type.STRING },
        },
        required: ['hex', 'name', 'usage', 'detailedUsage', 'contrastInfo'],
      },
    },
    theme: {
      type: Type.OBJECT,
      properties: {
        light: themeSchema(),
        dark: themeSchema(),
      },
      required: ['light', 'dark'],
    },
    typography: {
      type: Type.OBJECT,
      properties: {
        headerFamily: { type: Type.STRING, description: 'Name of a Google Font for headers' },
        bodyFamily: { type: Type.STRING, description: 'Name of a Google Font for body text' },
        reasoning: { type: Type.STRING },
      },
      required: ['headerFamily', 'bodyFamily', 'reasoning'],
    },
  },
  required: ['tagline', 'brandVoice', 'colors', 'theme', 'typography'],
};

function themeSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      background: HEX_SCHEMA,
      surface: HEX_SCHEMA,
      textPrimary: HEX_SCHEMA,
      textSecondary: HEX_SCHEMA,
      accent: HEX_SCHEMA,
      border: HEX_SCHEMA,
    },
    required: ['background', 'surface', 'textPrimary', 'textSecondary', 'accent', 'border'],
  };
}

export interface IdentityDraft {
  identity: BrandIdentity;
  /** Colour codes the model wrote badly and Mantle corrected, as `field: "before" -> "after"`. */
  repairs: string[];
}

/** The BrandStudio plus its two halves, so each can be run and timed alone. */
export interface GeminiBrandStudio extends BrandStudio {
  generateIdentity(mission: string): Promise<IdentityDraft>;
  generateLogoPair(mission: string, imageSize: ImageSize, style?: LogoStyle): Promise<LogoResult>;
  /** Draws the secondary mark from a finished primary logo, so the two read as one family. */
  deriveSecondaryMark(request: DeriveSecondaryRequest): Promise<string>;
  /** Draws one variation, so each can be timed and can fail on its own. */
  generateVariation(image: string, kind: VariationKind, options?: VariationOptions): Promise<string>;
}

export interface DeriveSecondaryRequest extends LogoStyle {
  mission: string;
  /** The primary logo as a base64 image data URL. */
  primary: string;
  imageSize: ImageSize;
}

export const createGeminiBrandStudio = (
  apiKey: string,
  models: Readonly<GeminiModelProfile> = DEFAULT_GEMINI_MODEL_PROFILE,
): GeminiBrandStudio => {
  const normalizedKey = apiKey.trim();
  if (!normalizedKey) {
    throw new BrandStudioError('authentication', 'A Gemini API key is required.');
  }

  const client = new GoogleGenAI({ apiKey: normalizedKey });
  const transparent = models.imageBackground === 'transparent';
  const backdrop = logoBackdrop(models.imageBackground);
  // SDK 2.20 drops image settings it does not know, so `background` has to
  // travel in extraBody, which is merged into the request as written.
  const imageRequest = (imageSize: ImageSize) => ({
    responseModalities: ['IMAGE'],
    imageConfig: { aspectRatio: '1:1', imageSize },
    ...(transparent ? { httpOptions: { extraBody: { generationConfig: { imageConfig: { background: 'transparent' } } } } } : {}),
  });

  const generateIdentity = async (mission: string): Promise<IdentityDraft> => {
    const response = await runGeminiRequest(() => client.models.generateContent({
      model: models.strategy,
      contents: identityPrompt(mission),
      config: {
        responseMimeType: 'application/json',
        responseSchema: identitySchema,
      },
    }));

    if (!response.text) {
      throw new BrandStudioError('invalid-response', 'Gemini returned no brand identity.');
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(response.text);
    } catch (error) {
      throw new BrandStudioError('invalid-response', 'Gemini returned malformed brand identity data.', { cause: error });
    }

    const repairs: string[] = [];
    const identity = decodeBrandIdentity(parsed, mission, repairs);
    return { identity, repairs };
  };

  const generateLogoPair = async (mission: string, imageSize: ImageSize, style?: LogoStyle): Promise<LogoResult> => {
    const [primaryResponse, secondaryResponse] = await runGeminiRequest(() => Promise.all([
      client.models.generateContent({
        model: models.image,
        contents: { parts: [{ text: primaryLogoPrompt(mission, backdrop, style) }] },
        config: imageRequest(imageSize),
      }),
      client.models.generateContent({
        model: models.image,
        contents: { parts: [{ text: secondaryLogoPrompt(mission, backdrop, style) }] },
        config: imageRequest(imageSize),
      }),
    ]));

    return {
      primary: extractRequiredImage(primaryResponse, 'primary logo'),
      secondary: extractRequiredImage(secondaryResponse, 'secondary logo'),
      variations: [],
    };
  };

  const derivedSecondary = async (mission: string, primary: string, imageSize: ImageSize, style: LogoStyle, feedback?: string): Promise<string> => {
    const inlineData = decodeImageDataUrl(primary);
    const prompt = withFeedback(derivedSecondaryPrompt(mission, backdrop, style), feedback);
    const response = await runGeminiRequest(() => client.models.generateContent({
      model: models.image,
      contents: { parts: [{ inlineData }, { text: prompt }] },
      config: imageRequest(imageSize),
    }));
    return extractRequiredImage(response, 'secondary logo');
  };

  const generateVariation = async (image: string, kind: VariationKind, options: VariationOptions = {}): Promise<string> => {
    const inlineData = decodeImageDataUrl(image);
    const response = await runGeminiRequest(() => client.models.generateContent({
      model: models.image,
      contents: { parts: [{ inlineData }, { text: variationPrompt(kind, backdrop, options) }] },
      config: imageRequest(options.imageSize ?? '1K'),
    }));
    return extractRequiredImage(response, VARIATION_LABELS[kind]);
  };

  return {
    generateIdentity: mission => generateIdentity(requireText(mission, 'mission')),
    generateLogoPair: (mission, imageSize, style) => generateLogoPair(requireText(mission, 'mission'), imageSize, style),

    async deriveSecondaryMark(request: DeriveSecondaryRequest): Promise<string> {
      return derivedSecondary(requireText(request.mission, 'mission'), request.primary, request.imageSize, request);
    },

    async generateBrand(request: GenerateBrandRequest): Promise<BrandDraft> {
      const mission = requireText(request.mission, 'mission');
      // Each step feeds the next: the identity's palette colours the primary
      // logo, and the secondary mark is drawn from the finished primary.
      const { identity } = await generateIdentity(mission);
      const style: LogoStyle = { palette: identity.colors, detail: request.logoDetail ?? 'simple' };

      const primaryResponse = await runGeminiRequest(() => client.models.generateContent({
        model: models.image,
        contents: { parts: [{ text: primaryLogoPrompt(mission, backdrop, style) }] },
        config: imageRequest(request.imageSize),
      }));
      const primary = extractRequiredImage(primaryResponse, 'primary logo');

      // A brand with no secondary mark is still usable, and the mark can be
      // regenerated on its own, so its failure does not discard the rest.
      const secondary = await derivedSecondary(mission, primary, request.imageSize, style).catch(() => null);
      return { identity, logos: { primary, secondary, variations: [] } };
    },

    async regenerateLogo(request: RegenerateLogoRequest): Promise<string> {
      const mission = requireText(request.mission, 'mission');
      if (request.kind === 'secondary' && request.primary) {
        return derivedSecondary(mission, request.primary, request.imageSize ?? '1K', request, request.feedback);
      }
      const basePrompt = request.kind === 'primary'
        ? primaryLogoPrompt(mission, backdrop, request)
        : secondaryLogoPrompt(mission, backdrop, request);
      const prompt = withFeedback(basePrompt, request.feedback);

      const response = await runGeminiRequest(() => client.models.generateContent({
        model: models.image,
        contents: { parts: [{ text: prompt }] },
        config: imageRequest(request.imageSize ?? '1K'),
      }));

      return extractRequiredImage(response, `${request.kind} logo`);
    },

    async refineLogo(request: RefineLogoRequest): Promise<string> {
      const instruction = requireText(request.instruction, 'refinement instruction');
      const inlineData = decodeImageDataUrl(request.image);
      const response = await runGeminiRequest(() => client.models.generateContent({
        model: models.image,
        contents: {
          parts: [
            { inlineData },
            { text: refinePrompt(instruction, backdrop, request) },
          ],
        },
        config: imageRequest(request.imageSize ?? '1K'),
      }));

      return extractRequiredImage(response, 'refined logo');
    },

    generateVariation,

    async generateVariations(image: string, options: VariationOptions = {}): Promise<LogoVariation[]> {
      const kinds = options.kinds ?? DEFAULT_VARIATION_KINDS;
      return Promise.all(kinds.map(async kind => ({
        name: kind,
        label: VARIATION_LABELS[kind],
        image: await generateVariation(image, kind, options),
      })));
    },
  };
};

export function identityPrompt(mission: string): string {
  return `Create a comprehensive brand identity for a company with this mission: "${mission}".

1. Provide a color palette of 5 distinct colors (Hex, Name, Usage, Notes, Accessibility).
2. Define light and dark UI color schemes derived from the palette, including background, surface, primary text, secondary text, border, and accent colors.
3. Provide a typography pairing.
4. Provide a tagline and brand voice.

Write every colour as a six-digit hex code with a leading #, for example #1E7A6D.`;
}

export function logoBackdrop(imageBackground?: 'transparent'): string {
  return imageBackground === 'transparent' ? 'a transparent background' : 'a solid pure white (#FFFFFF) background';
}

const FRAME_RULE = 'Centre it and let it fill about 80% of the canvas, with even margins.';
const FLAT_COLOUR_RULE = 'Use flat, solid colours only: no gradients, shadows, glows, or 3D effects.';

const SIMPLE_RULE = 'Keep it simple: build the symbol from at most five solid shapes. No fine lines, hatching, or small repeated details. No enclosing badge, ring, or frame.';

function detailRule(detail?: LogoDetail): string {
  return detail === 'simple' ? `\n${SIMPLE_RULE}` : '';
}

function paletteRule(palette?: readonly Color[]): string {
  if (!palette?.length) return '';
  const colours = palette.map(color => `${color.hex} (${color.name}: ${color.usage})`).join('; ');
  return `\nUse only colours from this brand palette, two or three of them at most: ${colours}.
These colours are for the mark itself, never for the background.`;
}

export function primaryLogoPrompt(mission: string, backdrop: string, style?: LogoStyle): string {
  return `Design a primary logo for a brand with this mission: ${mission}.
Style: minimalist, vector-like, professional, and scalable.
The only text allowed is the brand name. No tagline, slogan, or small print.${detailRule(style?.detail)}
${FLAT_COLOUR_RULE}${paletteRule(style?.palette)}
Isolate the logo on ${backdrop}. ${FRAME_RULE} Avoid photorealistic scenes.`;
}

export function secondaryLogoPrompt(mission: string, backdrop: string, style?: LogoStyle): string {
  return `Design a secondary brand mark for a brand with this mission: ${mission}.
Style: abstract, complementary to the primary logo, monoline or solid shape.${detailRule(style?.detail)}
${FLAT_COLOUR_RULE}${paletteRule(style?.palette)}
Isolate the mark on ${backdrop}. ${FRAME_RULE}`;
}

export function derivedSecondaryPrompt(mission: string, backdrop: string, style?: LogoStyle): string {
  const simplify = style?.detail === 'simple'
    ? `\n${SIMPLE_RULE} If the primary logo is busier than that, keep only its one or two strongest elements.`
    : '';
  return `The attached image is the primary logo for a brand with this mission: ${mission}.
Design its secondary brand mark: an icon-only companion for app icons and favicons.
Keep the primary logo's symbol, line weight, and colours so the two read as one family. Remove the wordmark and any tagline.
Any letterform must stay clearly readable as that letter. Keep the shape simple enough to recognise at 32 pixels.${simplify}
${FLAT_COLOUR_RULE}${paletteRule(style?.palette)}
Isolate the mark on ${backdrop}. ${FRAME_RULE} Return only the mark.`;
}

function withFeedback(prompt: string, feedback?: string): string {
  const adjustment = feedback?.trim();
  return adjustment ? `${prompt}\n\nImportant adjustment: ${adjustment}` : prompt;
}

export function refinePrompt(instruction: string, backdrop: string, style?: LogoStyle): string {
  return `Modify this logo based on the following instruction: ${instruction}.
Change only what the instruction asks for. Keep every other shape, colour, and position as it is.${detailRule(style?.detail)}
${FLAT_COLOUR_RULE}${paletteRule(style?.palette)}
Keep ${backdrop}, and return only the revised logo.`;
}

export const DEFAULT_VARIATION_KINDS: readonly VariationKind[] = ['simplified', 'monochrome', 'outline'];

export const VARIATION_LABELS: Record<VariationKind, string> = {
  simplified: 'Simplified Icon',
  detailed: 'Detailed (Print)',
  reversed: 'Reversed (Dark Backgrounds)',
  monochrome: 'Monochrome (B&W)',
  outline: 'Outline Version',
};

export function variationPrompt(kind: VariationKind, backdrop: string, options: VariationOptions = {}): string {
  switch (kind) {
    case 'simplified':
      return `Create a simplified flat vector icon version. Use high contrast, remove small details, and keep ${backdrop}.`;
    case 'monochrome':
      return `Create a strict black-and-white version: solid black shapes with clean, sharp edges. No greyscale, texture, or distressing. Keep ${backdrop}.`;
    case 'outline':
      return `Create a line-art outline version: trace every shape with one even line of medium weight, thick enough to stay visible at small sizes, with no fill. Keep any wordmark as solid text. Use one dark colour and keep ${backdrop}.`;
    case 'detailed':
      return `Create the detailed, print-ready version of this logo, for uses such as a business card or letterhead.
Keep the same symbol, composition, wording, and colours, so it is clearly the same logo.
Add clearly visible craft inside its existing shapes: flat inner contour lines, fine parallel linework, and refined corners and joins. Keep every surface flat, with no bevels, highlights, or shading. The added detail must be obvious at a glance beside the original.
Do not add new objects, extra text, or an enclosing badge or frame.
${FLAT_COLOUR_RULE}${paletteRule(options.palette)}
Keep ${backdrop}. ${FRAME_RULE}`;
    case 'reversed': {
      const dark = options.darkBackground ?? '#111111';
      const light = options.lightInk ?? '#FFFFFF';
      const placement = backdrop === logoBackdrop('transparent')
        ? `Keep a transparent background. The logo will be placed on ${dark}.`
        : `Place it on a solid ${dark} background that fills the whole canvas.`;
      return `Create the reversed version of this logo, for use on dark backgrounds.
Keep every shape, letter, and position exactly as it is. Change colours only.
${placement}
Recolour black, near-black, and other dark elements to ${light} so every part stays clearly visible. Keep accent colours that already stand out against ${dark}.
${FLAT_COLOUR_RULE}`;
    }
  }
}

function requireText(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new BrandStudioError('invalid-request', `A ${label} is required.`);
  }
  return normalized;
}

function decodeImageDataUrl(value: string): { mimeType: string; data: string } {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(value);
  if (!match) {
    throw new BrandStudioError('invalid-request', 'The logo must be a base64 image data URL.');
  }
  return { mimeType: match[1], data: match[2].replace(/\s/g, '') };
}

function extractRequiredImage(response: unknown, label: string): string {
  const record = asRecord(response);
  const candidates = record?.candidates;
  if (!Array.isArray(candidates)) return missingImage(label);
  const firstCandidate = asRecord(candidates[0]);
  const content = asRecord(firstCandidate?.content);
  const parts = content?.parts;
  if (!Array.isArray(parts)) return missingImage(label);

  for (const part of parts) {
    const inlineData = asRecord(asRecord(part)?.inlineData);
    if (typeof inlineData?.data === 'string') {
      const mimeType = typeof inlineData.mimeType === 'string' ? inlineData.mimeType : 'image/png';
      return `data:${mimeType};base64,${inlineData.data}`;
    }
  }
  return missingImage(label);
}

function missingImage(label: string): never {
  throw new BrandStudioError('invalid-response', `Gemini returned no ${label} image.`);
}

async function runGeminiRequest<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    if (error instanceof BrandStudioError) throw error;
    throw normalizeGeminiError(error);
  }
}

function normalizeGeminiError(error: unknown): BrandStudioError {
  const record = asRecord(error);
  const status = typeof record?.status === 'number' ? record.status : undefined;
  const message = error instanceof Error ? error.message : String(error);

  if (status === 401 || status === 403 || /api key|unauth|permission/i.test(message)) {
    return new BrandStudioError('authentication', 'The Gemini API key was rejected.', { cause: error });
  }
  if (status === 429 || /rate.?limit|quota/i.test(message)) {
    return new BrandStudioError('rate-limit', 'Gemini is rate-limited. Please try again shortly.', { cause: error });
  }
  if (status === 400) {
    return new BrandStudioError('invalid-request', 'Gemini rejected the generation request.', { cause: error });
  }
  return new BrandStudioError('provider-unavailable', 'Gemini could not complete the request.', { cause: error });
}

function decodeBrandIdentity(value: unknown, mission: string, repairs: string[]): BrandIdentity {
  const record = requireRecord(value, 'brand identity');
  const colorsValue = record.colors;
  if (!Array.isArray(colorsValue) || colorsValue.length === 0) {
    throw invalidIdentity('colors');
  }

  return {
    mission,
    tagline: requireString(record.tagline, 'tagline'),
    brandVoice: requireString(record.brandVoice, 'brand voice'),
    colors: colorsValue.map((color, index) => decodeColor(color, index, repairs)),
    theme: {
      light: decodeTheme(requireRecord(record.theme, 'theme').light, 'light theme', repairs),
      dark: decodeTheme(requireRecord(record.theme, 'theme').dark, 'dark theme', repairs),
    },
    typography: {
      headerFamily: requireString(requireRecord(record.typography, 'typography').headerFamily, 'header font'),
      bodyFamily: requireString(requireRecord(record.typography, 'typography').bodyFamily, 'body font'),
      reasoning: requireString(requireRecord(record.typography, 'typography').reasoning, 'typography reasoning'),
    },
  };
}

function decodeColor(value: unknown, index: number, repairs: string[]): Color {
  const record = requireRecord(value, 'color');
  return {
    hex: requireHex(record.hex, `color ${index + 1} hex`, repairs),
    name: requireString(record.name, 'color name'),
    usage: requireString(record.usage, 'color usage'),
    detailedUsage: requireString(record.detailedUsage, 'detailed color usage'),
    contrastInfo: requireString(record.contrastInfo, 'color contrast information'),
  };
}

function decodeTheme(value: unknown, label: string, repairs: string[]): ThemeColors {
  const record = requireRecord(value, label);
  return {
    background: requireHex(record.background, `${label} background`, repairs),
    surface: requireHex(record.surface, `${label} surface`, repairs),
    textPrimary: requireHex(record.textPrimary, `${label} primary text`, repairs),
    textSecondary: requireHex(record.textSecondary, `${label} secondary text`, repairs),
    accent: requireHex(record.accent, `${label} accent`, repairs),
    border: requireHex(record.border, `${label} border`, repairs),
  };
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  const record = asRecord(value);
  if (!record) throw invalidIdentity(label);
  return record;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw invalidIdentity(label, { received: value });
  return value.trim();
}

/**
 * Returns a CSS-safe hex colour. Models sometimes drop the leading # or wrap
 * the code in extra words; those are corrected and noted in `repairs`.
 * Anything with no recoverable hex code is rejected.
 */
export function requireHex(value: unknown, label: string, repairs: string[]): string {
  const raw = requireString(value, label);
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw)) return raw;

  const bare = /^(?:0x)?([0-9a-f]{6}|[0-9a-f]{8}|[0-9a-f]{3})$/i.exec(raw);
  const embedded = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i.exec(raw);
  const digits = bare?.[1] ?? embedded?.[1];
  if (!digits) throw invalidIdentity(label, { received: raw });

  const repaired = `#${digits}`;
  repairs.push(`${label}: "${raw}" -> "${repaired}"`);
  return repaired;
}

/** `detail.received` rides along as the error's cause, so a bad value can be diagnosed. */
function invalidIdentity(field: string, detail?: { received: unknown }): BrandStudioError {
  const cause = detail && new Error(`Received ${(JSON.stringify(detail.received) ?? 'nothing').slice(0, 120)}`);
  return new BrandStudioError('invalid-response', `Gemini returned an invalid ${field}.`, cause && { cause });
}

