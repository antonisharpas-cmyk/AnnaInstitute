/**
 * The two showrooms the buyers are sent to, and the partner category each
 * one's people sit under in Partners: Studio Bagno under Bathrooms, Ocriam
 * under Kitchens. Plain values only, so the partner form can use them too.
 */
export const CATEGORY_OF_SHOWROOM = {
  BATHROOMS_TILES: "BATHROOMS",
  TIMBER: "KITCHENS",
} as const;

/** The partner categories that can receive the buyers' details. */
export const SHOWROOM_CATEGORIES: string[] = Object.values(CATEGORY_OF_SHOWROOM);
