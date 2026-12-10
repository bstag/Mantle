import JSZip from 'jszip';
import { BrandIdentity, ImageSize, LogoResult, ThemeColors } from '../types';
import { LogoDetail } from '../modules/brand-studio/BrandStudio';

export interface BrandProject {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  imageSize: ImageSize;
  /** The style the logos were drawn in. Absent on brands made before the choice existed. */
  logoDetail?: LogoDetail;
  identity: BrandIdentity;
  logos: LogoResult;
}

export type ProjectSummary = Pick<BrandProject, 'id' | 'name' | 'updatedAt'> & { thumbnail: string | null };
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('This file is missing valid brand data.');
  return value as Record<string, unknown>;
}

function text(value: unknown, maxLength = 10000): string {
  if (typeof value !== 'string' || value.length > maxLength) throw new Error('This file contains invalid brand text.');
  return value;
}

function color(value: unknown): string {
  const result = text(value, 9);
  if (!/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.test(result)) throw new Error('This file contains an invalid color.');
  return result;
}

function theme(value: unknown): ThemeColors {
  const source = object(value);
  return {
    background: color(source.background), surface: color(source.surface),
    textPrimary: color(source.textPrimary), textSecondary: color(source.textSecondary),
    accent: color(source.accent), border: color(source.border),
  };
}

export function parseIdentity(value: unknown): BrandIdentity {
  const source = object(value);
  const themes = object(source.theme);
  const fonts = object(source.typography);
  if (!Array.isArray(source.colors) || !source.colors.length || source.colors.length > 100) {
    throw new Error('This file needs a valid color palette.');
  }
  return {
    mission: text(source.mission), tagline: text(source.tagline), brandVoice: text(source.brandVoice),
    colors: source.colors.map(value => {
      const entry = object(value);
      return {
        hex: color(entry.hex), name: text(entry.name), usage: text(entry.usage),
        detailedUsage: text(entry.detailedUsage ?? ''), contrastInfo: text(entry.contrastInfo ?? ''),
      };
    }),
    theme: { light: theme(themes.light), dark: theme(themes.dark) },
    typography: {
      headerFamily: text(fonts.headerFamily, 200), bodyFamily: text(fonts.bodyFamily, 200),
      reasoning: text(fonts.reasoning ?? ''),
    },
  };
}

function image(value: unknown): string | null {
  if (value === null) return null;
  const result = text(value, MAX_UNPACKED_BYTES);
  if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(result)) {
    throw new Error('This project contains an unsupported logo image.');
  }
  return result;
}

export function createProject(identity: BrandIdentity, logos: LogoResult, name = identity.tagline || 'Untitled brand', imageSize: ImageSize = '1K', logoDetail?: LogoDetail): BrandProject {
  const now = Date.now();
  return { schemaVersion: 1, id: crypto.randomUUID(), name: name.slice(0, 200), createdAt: now, updatedAt: now, imageSize, ...(logoDetail ? { logoDetail } : {}), identity, logos };
}

export function parseProject(value: unknown): BrandProject {
  const source = object(value);
  if (source.schemaVersion !== 1) throw new Error('This project version is not supported. Please open its brand package ZIP instead.');
  const logos = object(source.logos);
  if (!Array.isArray(logos.variations) || logos.variations.length > 100) throw new Error('This project contains invalid logo variations.');
  const parsedLogos: LogoResult = {
    primary: image(logos.primary), secondary: image(logos.secondary),
    variations: logos.variations.map(value => {
      const entry = object(value);
      const variationImage = image(entry.image);
      if (!variationImage) throw new Error('A logo variation is missing its image.');
      return { name: text(entry.name, 200), label: text(entry.label, 200), image: variationImage };
    }),
  };
  const size = source.imageSize;
  if (size !== '1K' && size !== '2K' && size !== '4K') throw new Error('This project contains an invalid image size.');
  // Imported backups always get a fresh ID, so opening one cannot overwrite another brand.
  const detail = source.logoDetail;
  if (detail !== undefined && detail !== 'simple' && detail !== 'detailed') throw new Error('This project contains an invalid logo style.');
  return createProject(parseIdentity(source.identity), parsedLogos, text(source.name, 200), size, detail);
}

async function readZipFile(entry: JSZip.JSZipObject, budget: { remaining: number }): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let length = 0;
    // JSZip 3.10.1 exposes this stream at runtime but omits it from JSZipObject's types.
    const stream = (entry as JSZip.JSZipObject & {
      internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
    }).internalStream('uint8array');
    stream.on('data', chunk => {
      budget.remaining -= chunk.length;
      if (budget.remaining < 0) {
        stream.pause();
        reject(new Error('The unpacked brand package is too large. Maximum size is 100 MB.'));
        return;
      }
      chunks.push(chunk);
      length += chunk.length;
    });
    stream.on('error', reject);
    stream.on('end', () => {
      const output = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
      resolve(output);
    });
    stream.resume();
  });
}

function imageDataUrl(bytes: Uint8Array): string {
  let mime: string;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) mime = 'image/png';
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) mime = 'image/jpeg';
  else if (new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP') mime = 'image/webp';
  else throw new Error('The package contains a logo that is not a PNG, JPEG, or WebP image.');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return `data:${mime};base64,${btoa(binary)}`;
}

export async function importProject(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<BrandProject> {
  if (file.size > MAX_FILE_BYTES) throw new Error('Choose a brand file smaller than 50 MB.');
  const bytes = await file.arrayBuffer();
  if (!file.name.toLowerCase().endsWith('.zip')) {
    if (!file.name.toLowerCase().endsWith('.json')) throw new Error('Choose a Mantle ZIP package or JSON project file.');
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const source = object(value);
    return 'schemaVersion' in source
      ? parseProject(source)
      : createProject(parseIdentity(source), { primary: null, secondary: null, variations: [] });
  }

  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  if (entries.length > 2000) throw new Error('This package contains too many files.');
  const identities = entries.filter(entry => /(?:^|\/)mantle-identity\.json$/.test(entry.name) && !entry.name.startsWith('__MACOSX/'));
  if (identities.length !== 1) throw new Error('Choose a package containing exactly one mantle-identity.json file.');
  const budget = { remaining: MAX_UNPACKED_BYTES };
  const identity = parseIdentity(JSON.parse(new TextDecoder().decode(await readZipFile(identities[0], budget))));
  const base = identities[0].name.slice(0, -'mantle-identity.json'.length);
  const readImage = async (name: string): Promise<string | null> => {
    const entry = zip.file(`${base}sigils/${name}`);
    return entry ? imageDataUrl(await readZipFile(entry, budget)) : null;
  };
  const primary = await readImage('primary-sigil.png');
  const secondary = await readImage('secondary-crest.png');
  const variations: LogoResult['variations'] = [];
  for (const entry of entries) {
    if (!entry.name.startsWith(`${base}sigils/`)) continue;
    const filename = entry.name.slice(`${base}sigils/`.length);
    const match = /^variation-(.+)\.png$/.exec(filename);
    if (!match || match[1].endsWith('-transparent')) continue;
    if (variations.length >= 100) throw new Error('This package contains too many logo variations.');
    const name = match[1];
    variations.push({ name, label: name.charAt(0).toUpperCase() + name.slice(1), image: imageDataUrl(await readZipFile(entry, budget)) });
  }
  return createProject(identity, { primary, secondary, variations }, file.name.replace(/(?:_Mantle_Package)?\.zip$/i, '').replace(/_/g, ' '));
}

export function downloadProject(project: BrandProject): void {
  // Explicit fields keep credentials and unrelated application state out of backups.
  const { schemaVersion, id, name, createdAt, updatedAt, imageSize, logoDetail, identity, logos } = project;
  const blob = new Blob([JSON.stringify({ schemaVersion, id, name, createdAt, updatedAt, imageSize, logoDetail, identity, logos })], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'Mantle'}.mantle.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
