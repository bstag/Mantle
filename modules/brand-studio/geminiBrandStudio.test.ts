import { beforeEach, describe, expect, it, vi } from 'vitest';

const gemini = vi.hoisted(() => {
  const generateContent = vi.fn();
  const GoogleGenAI = vi.fn(function MockGoogleGenAI() {
    return { models: { generateContent } };
  });
  return { generateContent, GoogleGenAI };
});

vi.mock('@google/genai', () => ({
  GoogleGenAI: gemini.GoogleGenAI,
  Type: {
    OBJECT: 'OBJECT',
    ARRAY: 'ARRAY',
    STRING: 'STRING',
  },
}));

import { BrandStudioError } from './BrandStudio';
import { createGeminiBrandStudio } from './geminiBrandStudio';
import { DEFAULT_GEMINI_MODEL_PROFILE } from './geminiModelProfile';

const identity = {
  tagline: 'Built to endure',
  brandVoice: 'Confident and clear',
  colors: [{
    hex: '#112233',
    name: 'Iron',
    usage: 'Primary',
    detailedUsage: 'Use for primary actions.',
    contrastInfo: 'AA on white',
  }],
  theme: {
    light: {
      background: '#ffffff',
      surface: '#f5f5f5',
      textPrimary: '#111111',
      textSecondary: '#444444',
      accent: '#112233',
      border: '#dddddd',
    },
    dark: {
      background: '#111111',
      surface: '#222222',
      textPrimary: '#ffffff',
      textSecondary: '#cccccc',
      accent: '#88aacc',
      border: '#444444',
    },
  },
  typography: {
    headerFamily: 'Merriweather',
    bodyFamily: 'Inter',
    reasoning: 'Authority with clarity.',
  },
};

const imageResponse = (data: string) => ({
  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data } }] } }],
});

describe('Gemini BrandStudio adapter', () => {
  beforeEach(() => {
    gemini.generateContent.mockReset();
    gemini.GoogleGenAI.mockClear();
  });

  it('pins the deploy profile to the models chosen in the compare runs', () => {
    expect(DEFAULT_GEMINI_MODEL_PROFILE).toEqual({
      strategy: 'gemini-4-hydrogen',
      image: 'gemini-nano-banana-3',
    });
  });

  it('generates a validated Mantle draft through the BrandStudio interface', async () => {
    gemini.generateContent.mockImplementation((request: { config?: { responseMimeType?: string }; contents?: unknown }) => {
      if (request.config?.responseMimeType === 'application/json') {
        return Promise.resolve({ text: JSON.stringify(identity) });
      }
      const serialized = JSON.stringify(request.contents);
      return Promise.resolve(imageResponse(serialized.includes('Design a primary logo') ? 'primary' : 'secondary'));
    });

    const studio = createGeminiBrandStudio('test-key', {
      strategy: 'strategy-model',
      image: 'image-model',
    });
    const draft = await studio.generateBrand({ mission: '  Durable logistics  ', imageSize: '2K' });

    expect(draft.identity).toEqual({ ...identity, mission: 'Durable logistics' });
    expect(draft.logos).toEqual({
      primary: 'data:image/png;base64,primary',
      secondary: 'data:image/png;base64,secondary',
      variations: [],
    });
    expect(gemini.generateContent.mock.calls.map(([request]) => request.model)).toEqual([
      'strategy-model',
      'image-model',
      'image-model',
    ]);
    expect(gemini.generateContent.mock.calls.slice(1).map(([request]) => request.config.responseModalities)).toEqual([
      ['IMAGE'],
      ['IMAGE'],
    ]);

    // The palette colours the primary, and the secondary is drawn from it.
    const [, primaryCall, secondaryCall] = gemini.generateContent.mock.calls.map(([request]) => request);
    expect(primaryCall.contents.parts[0].text).toContain('#112233 (Iron: Primary)');
    expect(primaryCall.contents.parts[0].text).toContain('at most five solid shapes');
    expect(secondaryCall.contents.parts[0].inlineData).toEqual({ mimeType: 'image/png', data: 'primary' });
    expect(secondaryCall.contents.parts[1].text).toContain('#112233 (Iron: Primary)');
  });

  it('keeps the brand when only the secondary mark fails', async () => {
    gemini.generateContent
      .mockResolvedValueOnce({ text: JSON.stringify(identity) })
      .mockResolvedValueOnce(imageResponse('primary'))
      .mockRejectedValueOnce(new Error('overloaded'));

    const draft = await createGeminiBrandStudio('test-key').generateBrand({ mission: 'A mission', imageSize: '1K', logoDetail: 'detailed' });

    expect(draft.logos).toEqual({ primary: 'data:image/png;base64,primary', secondary: null, variations: [] });
    expect(gemini.generateContent.mock.calls[1][0].contents.parts[0].text).not.toContain('at most five solid shapes');
  });

  it('redraws the secondary mark from the primary when one is supplied', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('mark'));

    await createGeminiBrandStudio('test-key').regenerateLogo({
      mission: 'A mission', kind: 'secondary', feedback: 'Bolder', primary: 'data:image/png;base64,cA==', imageSize: '2K',
    });

    const [request] = gemini.generateContent.mock.calls[0];
    expect(request.contents.parts[0].inlineData).toEqual({ mimeType: 'image/png', data: 'cA==' });
    expect(request.contents.parts[1].text).toContain('icon-only companion');
    expect(request.contents.parts[1].text).toContain('Important adjustment: Bolder');
    expect(request.config.imageConfig.imageSize).toBe('2K');
  });

  it('asks for an alpha channel only when the profile requests one', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('logo'));

    await createGeminiBrandStudio('test-key').generateLogoPair('A mission', '1K');
    await createGeminiBrandStudio('test-key', {
      strategy: 'strategy-model',
      image: 'image-model',
      imageBackground: 'transparent',
    }).generateLogoPair('A mission', '2K');

    const [opaque, , transparent] = gemini.generateContent.mock.calls.map(([request]) => request);
    expect(opaque.config.imageConfig).toEqual({ aspectRatio: '1:1', imageSize: '1K' });
    expect(opaque.config.httpOptions).toBeUndefined();
    expect(JSON.stringify(opaque.contents)).toContain('solid pure white (#FFFFFF) background');
    expect(JSON.stringify(opaque.contents)).toContain('No tagline');
    expect(JSON.stringify(opaque.contents)).toContain('fill about 80% of the canvas');
    expect(transparent.config.imageConfig).toEqual({ aspectRatio: '1:1', imageSize: '2K' });
    expect(transparent.config.httpOptions.extraBody).toEqual({
      generationConfig: { imageConfig: { background: 'transparent' } },
    });
    expect(JSON.stringify(transparent.contents)).toContain('transparent background');
    expect(JSON.stringify(transparent.contents)).not.toContain('white');
  });

  it('keeps logos flat and limits them to a supplied palette', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('logo'));
    const studio = createGeminiBrandStudio('test-key');

    await studio.generateLogoPair('A mission', '1K');
    await studio.generateLogoPair('A mission', '1K', { palette: identity.colors });

    const prompts = gemini.generateContent.mock.calls.map(([request]) => JSON.stringify(request.contents));
    expect(prompts).toHaveLength(4);
    for (const prompt of prompts) expect(prompt).toContain('no gradients');
    for (const prompt of prompts.slice(0, 2)) expect(prompt).not.toContain('brand palette');
    for (const prompt of prompts.slice(2)) expect(prompt).toContain('#112233 (Iron: Primary)');
    for (const prompt of prompts.slice(2)) expect(prompt).toContain('never for the background');
  });

  it('adds the simplicity limit only for the simple logo style', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('logo'));
    const studio = createGeminiBrandStudio('test-key');

    await studio.generateLogoPair('A mission', '1K', { detail: 'detailed' });
    await studio.generateLogoPair('A mission', '1K', { detail: 'simple' });
    await studio.deriveSecondaryMark({ mission: 'A mission', primary: 'data:image/png;base64,cA==', imageSize: '1K', detail: 'simple' });

    const prompts = gemini.generateContent.mock.calls.map(([request]) => JSON.stringify(request.contents));
    for (const prompt of prompts.slice(0, 2)) expect(prompt).not.toContain('at most five solid shapes');
    for (const prompt of prompts.slice(2)) expect(prompt).toContain('at most five solid shapes');
    expect(prompts[4]).toContain('keep only its one or two strongest elements');
  });

  it('derives the secondary mark from the primary image', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('derived'));

    const mark = await createGeminiBrandStudio('test-key').deriveSecondaryMark({
      mission: 'A mission',
      primary: 'data:image/png;base64,cHJpbWFyeQ==',
      imageSize: '1K',
      palette: identity.colors,
    });

    expect(mark).toBe('data:image/png;base64,derived');
    const [request] = gemini.generateContent.mock.calls[0];
    expect(request.contents.parts[0]).toEqual({ inlineData: { mimeType: 'image/png', data: 'cHJpbWFyeQ==' } });
    expect(request.contents.parts[1].text).toContain('icon-only companion');
    expect(request.contents.parts[1].text).toContain('#112233 (Iron: Primary)');
  });

  it('draws the original three variations unless asked for others', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('variant'));
    const studio = createGeminiBrandStudio('test-key');
    const primary = 'data:image/png;base64,cA==';

    const standard = await studio.generateVariations(primary);
    const chosen = await studio.generateVariations(primary, {
      kinds: ['detailed', 'reversed'],
      palette: identity.colors,
      imageSize: '2K',
      darkBackground: '#111111',
      lightInk: '#ffffff',
    });

    expect(standard.map(variation => variation.name)).toEqual(['simplified', 'monochrome', 'outline']);
    expect(chosen.map(variation => variation.label)).toEqual(['Detailed (Print)', 'Reversed (Dark Backgrounds)']);

    const [detailed, reversed] = gemini.generateContent.mock.calls.slice(3).map(([request]) => request);
    expect(detailed.config.imageConfig.imageSize).toBe('2K');
    expect(detailed.contents.parts[1].text).toContain('print-ready');
    expect(detailed.contents.parts[1].text).toContain('#112233 (Iron: Primary)');
    expect(reversed.contents.parts[1].text).toContain('solid #111111 background');
    expect(reversed.contents.parts[1].text).toContain('dark elements to #ffffff');
  });

  it('keeps refined and regenerated logos on the palette and style', async () => {
    gemini.generateContent.mockResolvedValue(imageResponse('logo'));
    const studio = createGeminiBrandStudio('test-key');
    const style = { palette: identity.colors, detail: 'simple' as const };

    await studio.refineLogo({ image: 'data:image/png;base64,cA==', instruction: 'Thicken the lines', imageSize: '2K', ...style });
    await studio.regenerateLogo({ mission: 'A mission', kind: 'secondary', feedback: 'More playful', ...style });

    const [refine, regenerate] = gemini.generateContent.mock.calls.map(([request]) => request);
    expect(refine.config.imageConfig.imageSize).toBe('2K');
    for (const text of [refine.contents.parts[1].text, regenerate.contents.parts[0].text]) {
      expect(text).toContain('#112233 (Iron: Primary)');
      expect(text).toContain('at most five solid shapes');
    }
    expect(refine.contents.parts[1].text).toContain('Change only what the instruction asks for');
    expect(regenerate.contents.parts[0].text).toContain('Important adjustment: More playful');
  });

  it('generates an identity alone without requesting images', async () => {
    gemini.generateContent.mockResolvedValue({ text: JSON.stringify(identity) });

    const result = await createGeminiBrandStudio('test-key').generateIdentity(' A mission ');

    expect(result.identity.mission).toBe('A mission');
    expect(result.repairs).toEqual([]);
    expect(gemini.generateContent).toHaveBeenCalledTimes(1);
  });

  it('repairs colour codes the model wrote without a leading #', async () => {
    const sloppy = structuredClone(identity);
    sloppy.colors[0].hex = '112233';
    sloppy.theme.dark.accent = ' #88aacc (Sky) ';
    gemini.generateContent.mockResolvedValue({ text: JSON.stringify(sloppy) });

    const result = await createGeminiBrandStudio('test-key').generateIdentity('A mission');

    expect(result.identity.colors[0].hex).toBe('#112233');
    expect(result.identity.theme.dark.accent).toBe('#88aacc');
    expect(result.repairs).toEqual([
      'color 1 hex: "112233" -> "#112233"',
      'dark theme accent: "#88aacc (Sky)" -> "#88aacc"',
    ]);
  });

  it('rejects a colour with no recoverable hex code', async () => {
    const broken = structuredClone(identity);
    broken.theme.light.border = 'light grey';
    gemini.generateContent.mockResolvedValue({ text: JSON.stringify(broken) });

    await expect(createGeminiBrandStudio('test-key').generateIdentity('A mission')).rejects.toMatchObject({
      code: 'invalid-response',
      message: 'Gemini returned an invalid light theme border.',
      cause: expect.objectContaining({ message: 'Received "light grey"' }),
    });
  });

  it('rejects structurally invalid identity output at the seam', async () => {
    gemini.generateContent.mockImplementation((request: { config?: { responseMimeType?: string } }) =>
      request.config?.responseMimeType === 'application/json'
        ? Promise.resolve({ text: JSON.stringify({ tagline: 'Incomplete' }) })
        : Promise.resolve(imageResponse('image')),
    );

    const studio = createGeminiBrandStudio('test-key');
    await expect(studio.generateBrand({ mission: 'A mission', imageSize: '1K' })).rejects.toMatchObject({
      name: 'BrandStudioError',
      code: 'invalid-response',
    });
  });

  it('normalizes provider authentication failures', async () => {
    gemini.generateContent.mockRejectedValue(Object.assign(new Error('API key invalid'), { status: 401 }));

    const studio = createGeminiBrandStudio('test-key');
    await expect(studio.regenerateLogo({ mission: 'A mission', kind: 'primary' })).rejects.toEqual(
      expect.objectContaining<Partial<BrandStudioError>>({
        name: 'BrandStudioError',
        code: 'authentication',
      }),
    );
  });

  it('rejects malformed source images before calling Gemini', async () => {
    const studio = createGeminiBrandStudio('test-key');

    await expect(studio.refineLogo({ image: 'not-an-image', instruction: 'Simplify it' })).rejects.toMatchObject({
      code: 'invalid-request',
    });
    expect(gemini.generateContent).not.toHaveBeenCalled();
  });
});

