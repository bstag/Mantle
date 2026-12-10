import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createProject, importProject, parseProject } from './projectService';
import { BrandIdentity } from '../types';

const fixturePath = new URL('../public/examples/mantle-brand/', import.meta.url);
const identity = JSON.parse(await readFile(new URL('mantle-identity.json', fixturePath), 'utf8')) as BrandIdentity;
const primary = await readFile(new URL('sigils/primary-sigil.png', fixturePath));
// The existing example uses JPEG content in a .png file, as older exports can do.
const sourceImage = `data:image/jpeg;base64,${primary.toString('base64')}`;

function file(name: string, bytes: Uint8Array | string): Pick<File, 'name' | 'size' | 'arrayBuffer'> {
  const content = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  return { name, size: content.byteLength, arrayBuffer: async () => Uint8Array.from(content).buffer };
}

async function packageFile(prefix = '') {
  const zip = new JSZip();
  zip.file(`${prefix}mantle-identity.json`, JSON.stringify(identity));
  for (const name of ['primary-sigil', 'secondary-crest', 'variation-simplified', 'variation-monochrome', 'variation-outline']) {
    zip.file(`${prefix}sigils/${name}.png`, await readFile(new URL(`sigils/${name}.png`, fixturePath)));
  }
  zip.file(`${prefix}sigils/variation-simplified-transparent.png`, primary);
  zip.file(`${prefix}sigils/primary-sigil.svg`, '<svg />');
  return file('Old_Brand_Mantle_Package.zip', await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
}

describe('opening Mantle brand files', () => {
  it('restores an existing exported package with its original logos and variations', async () => {
    const project = await importProject(await packageFile());
    expect(project.identity).toEqual(identity);
    expect(project.name).toBe('Old Brand');
    expect(project.logos.primary).toMatch(/^data:image\/jpeg;base64,/);
    expect(Buffer.from(project.logos.primary!.split(',')[1], 'base64').equals(primary)).toBe(true);
    expect(project.logos.secondary).toMatch(/^data:image\/(?:png|jpeg|webp);base64,/);
    expect(project.logos.variations.map(variation => variation.name).sort()).toEqual(['monochrome', 'outline', 'simplified']);
  });

  it('accepts a package inside a containing folder', async () => {
    expect((await importProject(await packageFile('old-brand/'))).identity).toEqual(identity);
  });

  it('opens an identity JSON without logos', async () => {
    const project = await importProject(file('mantle-identity.json', JSON.stringify(identity)));
    expect(project.identity).toEqual(identity);
    expect(project.logos).toEqual({ primary: null, secondary: null, variations: [] });
  });

  it('round-trips a full project without overwriting its original ID', async () => {
    const original = createProject(identity, { primary: sourceImage, secondary: null, variations: [{ name: 'custom', label: 'My custom mark', image: sourceImage }] }, 'Saved brand', '4K');
    const imported = await importProject(file('Saved_brand.mantle.json', JSON.stringify(original)));
    expect(imported.id).not.toBe(original.id);
    expect(imported.name).toBe(original.name);
    expect(imported.identity).toEqual(original.identity);
    expect(imported.logos).toEqual(original.logos);
    expect(imported.imageSize).toBe('4K');
  });

  it('strips unrecognized fields so unrelated data cannot enter a project', () => {
    const original = createProject(identity, { primary: null, secondary: null, variations: [] });
    const imported = parseProject({ ...original, apiKey: 'unrelated', identity: { ...identity, apiKey: 'unrelated' } });
    expect(imported).not.toHaveProperty('apiKey');
    expect(imported.identity).not.toHaveProperty('apiKey');
  });

  it('rejects an unknown project version', () => {
    const original = createProject(identity, { primary: null, secondary: null, variations: [] });
    expect(() => parseProject({ ...original, schemaVersion: 2 })).toThrow('version is not supported');
  });

  it('rejects malformed identity data before opening the dashboard', async () => {
    await expect(importProject(file('bad.json', JSON.stringify({ tagline: 'Incomplete' })))).rejects.toThrow('valid brand data');
    await expect(importProject(file('bad.json', JSON.stringify({ ...identity, theme: { ...identity.theme, light: { ...identity.theme.light, accent: 'url(example)' } } })))).rejects.toThrow();
  });

  it('rejects a ZIP with no identity or multiple identities', async () => {
    const zip = new JSZip();
    zip.file('README.md', 'not a brand');
    await expect(importProject(file('bad.zip', await zip.generateAsync({ type: 'uint8array' })))).rejects.toThrow('exactly one');
    zip.file('first/mantle-identity.json', JSON.stringify(identity));
    zip.file('second/mantle-identity.json', JSON.stringify(identity));
    await expect(importProject(file('bad.zip', await zip.generateAsync({ type: 'uint8array' })))).rejects.toThrow('exactly one');
  });

  it('rejects an invalid image instead of treating arbitrary content as a logo', async () => {
    const zip = new JSZip();
    zip.file('mantle-identity.json', JSON.stringify(identity));
    zip.file('sigils/primary-sigil.png', '<script>bad</script>');
    await expect(importProject(file('bad.zip', await zip.generateAsync({ type: 'uint8array' })))).rejects.toThrow('not a PNG');
  });

  it('rejects remote or executable logo URLs in a project file', () => {
    const original = createProject(identity, { primary: null, secondary: null, variations: [] });
    expect(() => parseProject({ ...original, logos: { ...original.logos, primary: 'https://example.com/logo.png' } })).toThrow('unsupported logo');
  });

  it('rejects an oversized upload before reading it', async () => {
    await expect(importProject({ name: 'huge.zip', size: 51 * 1024 * 1024, arrayBuffer: () => { throw new Error('should not read'); } })).rejects.toThrow('smaller than 50 MB');
  });

  it('restores identity-only ZIPs when no logos are available', async () => {
    const zip = new JSZip();
    zip.file('mantle-identity.json', JSON.stringify(identity));
    const project = await importProject(file('brand.zip', await zip.generateAsync({ type: 'uint8array' })));
    expect(project.logos).toEqual({ primary: null, secondary: null, variations: [] });
  });
});
