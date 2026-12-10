import { describe, expect, it } from 'vitest';
import { detectBackdrop, knockoutPixels, monochromePixels, removeBackdropPixels } from './imageUtils';

type Rgba = [number, number, number, number];

const WHITE: Rgba = [255, 255, 255, 255];
const PAPER: Rgba = [247, 246, 242, 255]; // A near-white brand colour, as Hydrogen often picks.
const GREEN: Rgba = [23, 107, 94, 255];
const CLEAR: Rgba = [0, 0, 0, 0];
const INK: Rgba = [17, 22, 29, 255];
const ORANGE: Rgba = [200, 110, 30, 255];

/** Builds pixel data from rows of single-letter cells. */
function image(rows: string[], legend: Record<string, Rgba>) {
  const width = rows[0].length;
  const data = new Uint8ClampedArray(width * rows.length * 4);
  rows.join('').split('').forEach((cell, index) => data.set(legend[cell], index * 4));
  const pixel = (x: number, y: number) => Array.from(data.slice((y * width + x) * 4, (y * width + x) * 4 + 4));
  return { data, width, height: rows.length, pixel };
}

const LEGEND = { w: WHITE, p: PAPER, g: GREEN, c: CLEAR, k: INK, o: ORANGE };

describe('removeBackdropPixels', () => {
  it('clears the white backdrop but keeps a near-white colour enclosed by the logo', () => {
    const logo = image([
      'wwwwwww',
      'wgggggw',
      'wgpppgw',
      'wgpppgw',
      'wgggggw',
      'wwwwwww',
    ], LEGEND);

    expect(removeBackdropPixels(logo.data, logo.width, logo.height)).toBe(true);

    expect(logo.pixel(0, 0)[3]).toBe(0);
    expect(logo.pixel(1, 1)).toEqual(GREEN);
    expect(logo.pixel(3, 2)).toEqual(PAPER);
  });

  it('keeps white that the logo fully encloses', () => {
    const logo = image([
      'wwwww',
      'wgggw',
      'wgwgw',
      'wgggw',
      'wwwww',
    ], LEGEND);

    removeBackdropPixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(2, 2)).toEqual(WHITE);
  });

  it('fades the blended rim instead of leaving a pale halo', () => {
    const blend: Rgba = [225, 235, 233, 255]; // Mostly white, a little green.
    const logo = image([
      'wwwww',
      'wbbbw',
      'wbgbw',
      'wbbbw',
      'wwwww',
    ], { ...LEGEND, b: blend });

    removeBackdropPixels(logo.data, logo.width, logo.height);

    const rimAlpha = logo.pixel(1, 1)[3];
    expect(rimAlpha).toBeGreaterThan(0);
    expect(rimAlpha).toBeLessThan(128);
    expect(logo.pixel(2, 2)).toEqual(GREEN);
  });

  it('removes an off-white backdrop by reading the corners', () => {
    const logo = image([
      'ppppp',
      'pgggp',
      'ppppp',
    ], LEGEND);

    removeBackdropPixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(0, 0)[3]).toBe(0);
    expect(logo.pixel(2, 1)).toEqual(GREEN);
  });

  it('leaves an already transparent image untouched', () => {
    const logo = image([
      'ccc',
      'cgc',
      'ccc',
    ], LEGEND);
    const before = Array.from(logo.data);

    expect(detectBackdrop(logo.data, logo.width, logo.height)).toBeNull();
    expect(removeBackdropPixels(logo.data, logo.width, logo.height)).toBe(false);
    expect(Array.from(logo.data)).toEqual(before);
  });
});

describe('knockoutPixels', () => {
  it('turns the logo white, and clears the backdrop and light inner shapes', () => {
    const logo = image([
      'wwwww',
      'wgggw',
      'wgpgw',
      'wgggw',
      'wwwww',
    ], LEGEND);

    knockoutPixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(1, 1)).toEqual([255, 255, 255, 255]);
    expect(logo.pixel(0, 0)[3]).toBe(0);
    expect(logo.pixel(2, 2)[3]).toBe(0);
  });
});

describe('monochromePixels', () => {
  it('turns coloured shapes black and leaves the white backdrop white', () => {
    const logo = image([
      'wwww',
      'wggw',
      'wwww',
    ], LEGEND);

    monochromePixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(1, 1)).toEqual([0, 0, 0, 255]);
    expect(logo.pixel(0, 0)).toEqual([255, 255, 255, 255]);
  });

  it('keeps a light inner shape open so detail inside a dark shape survives', () => {
    const logo = image([
      'wwwww',
      'wgggw',
      'wgpgw',
      'wgggw',
      'wwwww',
    ], LEGEND);

    monochromePixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(2, 2)).toEqual([255, 255, 255, 255]);
    expect(logo.pixel(1, 1)).toEqual([0, 0, 0, 255]);
  });

  it('leaves a gap where two differently coloured shapes touch', () => {
    const logo = image([
      'wwwwwwww',
      'wgggkkkw',
      'wgggkkkw',
      'wwwwwwww',
    ], LEGEND);

    monochromePixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(1, 1)).toEqual([0, 0, 0, 255]);
    expect(logo.pixel(3, 1)).toEqual([255, 255, 255, 255]);
    expect(logo.pixel(4, 1)).toEqual([255, 255, 255, 255]);
    expect(logo.pixel(6, 1)).toEqual([0, 0, 0, 255]);
  });

  it('does not shrink a shape because of its blended edge', () => {
    const blend: Rgba = [120, 170, 160, 255]; // Green fading into the white backdrop.
    const row = `w${'b'.repeat(2)}${'g'.repeat(1016)}${'b'.repeat(2)}www`;
    const logo = image(['w'.repeat(1024), row, row, row, 'w'.repeat(1024)], { ...LEGEND, b: blend });

    monochromePixels(logo.data, logo.width, logo.height);

    for (const x of [1, 3, 4, 5, 500, 1018, 1020]) expect(logo.pixel(x, 2)).toEqual([0, 0, 0, 255]);
  });

  it('keeps a transparent backdrop transparent', () => {
    const logo = image([
      'ccc',
      'cgc',
      'ccc',
    ], LEGEND);

    monochromePixels(logo.data, logo.width, logo.height);

    expect(logo.pixel(0, 0)[3]).toBe(0);
    expect(logo.pixel(1, 1)).toEqual([0, 0, 0, 255]);
  });
});
