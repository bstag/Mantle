/** How far a channel may sit from the backdrop colour and still count as backdrop. */
const BACKDROP_TOLERANCE = 10;
/** Edge pixels closer to the backdrop than this are blends, and are faded out. */
const EDGE_BLEND_RANGE = 72;
/** Two solid colours further apart than this are different shapes, not shading. */
const SHAPE_COLOUR_GAP = 48;

type Rgb = [number, number, number];

/**
 * The backdrop colour of a logo image, read from its corners, or null when
 * the image already has a transparent backdrop. Falls back to white when the
 * corners disagree, which is what the logo prompts ask for.
 */
export function detectBackdrop(data: Uint8ClampedArray, width: number, height: number): Rgb | null {
  const corners = [0, width - 1, (height - 1) * width, height * width - 1].map(pixel => pixel * 4);
  if (corners.some(offset => data[offset + 3] < 128)) return null;

  const [first, ...rest] = corners.map((offset): Rgb => [data[offset], data[offset + 1], data[offset + 2]]);
  const agree = rest.every(corner => distance(corner, first) <= BACKDROP_TOLERANCE);
  return agree ? first : [255, 255, 255];
}

/**
 * Makes the backdrop transparent, in place. Only pixels connected to the
 * image edge are cleared, so light brand colours inside the logo survive, and
 * the one-pixel rim where the logo was blended into the backdrop is faded to
 * avoid a pale halo. Returns false when there was nothing to remove.
 */
export function removeBackdropPixels(data: Uint8ClampedArray, width: number, height: number): boolean {
  const backdrop = detectBackdrop(data, width, height);
  if (!backdrop) return false;

  const isBackdrop = floodBackdrop(data, width, height, backdrop);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    if (isBackdrop[pixel]) {
      data[offset + 3] = 0;
      continue;
    }
    if (!touchesBackdrop(isBackdrop, pixel, width, height)) continue;
    const gap = distance([data[offset], data[offset + 1], data[offset + 2]], backdrop);
    if (gap < EDGE_BLEND_RANGE) data[offset + 3] = Math.round(data[offset + 3] * (gap / EDGE_BLEND_RANGE));
  }
  return true;
}

/**
 * Turns a logo into pure black on its backdrop, in place, keeping every shape
 * exactly where it is. Dark and mid-tone areas become black; areas as light
 * as the backdrop are left open. Where two differently coloured shapes touch,
 * a thin gap is left between them so each keeps its outline. An opaque
 * backdrop becomes white, a transparent one stays transparent.
 */
export function monochromePixels(data: Uint8ClampedArray, width: number, height: number): void {
  const backdrop = detectBackdrop(data, width, height);
  const isBackdrop = backdrop ? floodBackdrop(data, width, height, backdrop) : null;

  const open = new Uint8Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    const transparent = data[offset + 3] < 128;
    if (transparent || isBackdrop?.[pixel] || luminance(data[offset], data[offset + 1], data[offset + 2]) > 0.72) open[pixel] = 1;
  }
  separateTouchingColours(data, open, width, height);

  for (let pixel = 0; pixel < width * height; pixel++) {
    const offset = pixel * 4;
    const shade = open[pixel] ? 255 : 0;
    data[offset] = data[offset + 1] = data[offset + 2] = shade;
    data[offset + 3] = open[pixel] && !backdrop ? 0 : 255;
  }
}

/**
 * Opens a thin gap wherever two inked shapes of clearly different colours
 * meet, so they do not fuse into one black mass. The gap scales with the
 * image: about six pixels on a 1K logo.
 */
function separateTouchingColours(data: Uint8ClampedArray, open: Uint8Array, width: number, height: number): void {
  const reach = Math.max(1, Math.round(width / 340));
  // Pixels beside open areas are edge blends, not a shape's true colour, so
  // they are left out of the comparison. Otherwise every shape would shrink.
  const blended = dilate(open, width, height, Math.min(2, reach - 1));
  const steps = [1, -1, width, -width];
  const gap: number[] = [];

  for (let pixel = 0; pixel < width * height; pixel++) {
    if (blended[pixel]) continue;
    const x = pixel % width;
    const colour = rgbAt(data, pixel);
    search: for (const step of steps) {
      for (let distanceAway = 1; distanceAway <= reach; distanceAway++) {
        const other = pixel + step * distanceAway;
        if (other < 0 || other >= width * height) break;
        if (Math.abs(step) === 1 && Math.abs((other % width) - x) !== distanceAway) break;
        if (blended[other]) continue;
        if (distance(colour, rgbAt(data, other)) > SHAPE_COLOUR_GAP) {
          gap.push(pixel);
          break search;
        }
      }
    }
  }
  for (const pixel of gap) open[pixel] = 1;
}

/** The mask grown outward by `rounds` pixels. */
function dilate(mask: Uint8Array, width: number, height: number, rounds: number): Uint8Array {
  let current = mask;
  for (let round = 0; round < rounds; round++) {
    const next = current.slice();
    for (let pixel = 0; pixel < width * height; pixel++) {
      if (!current[pixel] && touchesBackdrop(current, pixel, width, height)) next[pixel] = 1;
    }
    current = next;
  }
  return current;
}

function rgbAt(data: Uint8ClampedArray, pixel: number): Rgb {
  return [data[pixel * 4], data[pixel * 4 + 1], data[pixel * 4 + 2]];
}

/**
 * Turns a logo into pure white on a transparent backdrop, in place: the
 * dark-background counterpart of monochromePixels, with the same shapes.
 */
export function knockoutPixels(data: Uint8ClampedArray, width: number, height: number): void {
  monochromePixels(data, width, height);
  for (let offset = 0; offset < width * height * 4; offset += 4) {
    const ink = data[offset] === 0 && data[offset + 3] === 255;
    data[offset] = data[offset + 1] = data[offset + 2] = 255;
    data[offset + 3] = ink ? 255 : 0;
  }
}

function floodBackdrop(data: Uint8ClampedArray, width: number, height: number, backdrop: Rgb): Uint8Array {
  const isBackdrop = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const visit = (pixel: number) => {
    if (isBackdrop[pixel]) return;
    const offset = pixel * 4;
    if (distance([data[offset], data[offset + 1], data[offset + 2]], backdrop) > BACKDROP_TOLERANCE) return;
    isBackdrop[pixel] = 1;
    queue[tail++] = pixel;
  };

  for (let x = 0; x < width; x++) { visit(x); visit((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { visit(y * width); visit(y * width + width - 1); }

  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    if (x > 0) visit(pixel - 1);
    if (x < width - 1) visit(pixel + 1);
    if (pixel >= width) visit(pixel - width);
    if (pixel < width * (height - 1)) visit(pixel + width);
  }
  return isBackdrop;
}

function touchesBackdrop(isBackdrop: Uint8Array, pixel: number, width: number, height: number): boolean {
  const x = pixel % width;
  return (x > 0 && isBackdrop[pixel - 1] === 1)
    || (x < width - 1 && isBackdrop[pixel + 1] === 1)
    || (pixel >= width && isBackdrop[pixel - width] === 1)
    || (pixel < width * (height - 1) && isBackdrop[pixel + width] === 1);
}

function distance(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

function luminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** Loads an image, lets `edit` rewrite its pixels, and returns the result as a PNG data URL. */
function editPixels(source: string, edit: (data: Uint8ClampedArray, width: number, height: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context not available'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      edit(imageData.data, canvas.width, canvas.height);
      ctx.putImageData(imageData, 0, 0);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('The image could not be loaded.'));
    img.src = source;
  });
}

export const processRemoveBackground = (base64Image: string): Promise<string> =>
  editPixels(base64Image, (data, width, height) => { removeBackdropPixels(data, width, height); });

/** An exact black-and-white version of a logo, made in the browser with no model call. */
export const processMonochrome = (base64Image: string): Promise<string> =>
  editPixels(base64Image, monochromePixels);

/** An exact white-on-transparent version of a logo, for dark backgrounds, with no model call. */
export const processKnockout = (base64Image: string): Promise<string> =>
  editPixels(base64Image, knockoutPixels);

export const downloadImage = (dataUrl: string, filename: string) => {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
};
