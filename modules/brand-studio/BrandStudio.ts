import { BrandIdentity, Color, ImageSize, LogoResult, LogoVariation } from '../../types';

export type LogoKind = 'primary' | 'secondary';

/**
 * How much the logo model may draw. 'simple' holds marks to a few solid
 * shapes that survive at icon size; 'detailed' leaves room for finer work
 * suited to print, such as a business card.
 */
export type LogoDetail = 'simple' | 'detailed';

export interface BrandDraft {
  identity: BrandIdentity;
  logos: LogoResult;
}

export interface GenerateBrandRequest {
  mission: string;
  imageSize: ImageSize;
  /** Defaults to 'simple'. */
  logoDetail?: LogoDetail;
}

/** Optional steering shared by every logo prompt. */
export interface LogoStyle {
  /** The identity's palette, to keep the logos in the brand's colours. */
  palette?: readonly Color[];
  /** Defaults to 'detailed', which adds no extra limit. */
  detail?: LogoDetail;
}

export interface RegenerateLogoRequest extends LogoStyle {
  mission: string;
  kind: LogoKind;
  feedback?: string;
  imageSize?: ImageSize;
  /**
   * The current primary logo. When given with kind 'secondary', the new mark
   * is drawn from it so the two stay one family.
   */
  primary?: string;
}

export interface RefineLogoRequest extends LogoStyle {
  image: string;
  instruction: string;
  /** Defaults to 1K. */
  imageSize?: ImageSize;
}

/**
 * The versions of a logo Mantle can draw from the finished mark.
 * 'simplified' and 'detailed' are opposites: ask for whichever the logo is not.
 * 'reversed' is the logo recoloured for dark backgrounds.
 */
export type VariationKind = 'simplified' | 'detailed' | 'reversed' | 'monochrome' | 'outline';

export interface VariationOptions {
  /** Defaults to simplified, monochrome and outline. */
  kinds?: readonly VariationKind[];
  palette?: readonly Color[];
  /** Defaults to 1K. */
  imageSize?: ImageSize;
  /** The dark surface a reversed logo will sit on, as a hex colour. */
  darkBackground?: string;
  /** The light colour that replaces dark ink in a reversed logo, as a hex colour. */
  lightInk?: string;
}

export interface BrandStudio {
  generateBrand(request: GenerateBrandRequest): Promise<BrandDraft>;
  regenerateLogo(request: RegenerateLogoRequest): Promise<string>;
  refineLogo(request: RefineLogoRequest): Promise<string>;
  generateVariations(image: string, options?: VariationOptions): Promise<LogoVariation[]>;
}

export type BrandStudioErrorCode =
  | 'authentication'
  | 'rate-limit'
  | 'invalid-request'
  | 'invalid-response'
  | 'provider-unavailable';

export class BrandStudioError extends Error {
  constructor(
    public readonly code: BrandStudioErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BrandStudioError';
  }
}

