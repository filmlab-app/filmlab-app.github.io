/**
 * The recipe catalog: everything that ships with the app.
 *
 *  - FilmLab's own 8 recipes (bundled.ts)
 *  - Recipes from Fuji X Weekly (https://fujixweekly.com, by Ritchie Roesch
 *    and contributors). Only the camera SETTINGS are included (as numbers),
 *    with a link to the original page — no text or photos from the site.
 *    The data was read from the site and converted with a script; anything
 *    that didn't map cleanly onto the camera's values was left out.
 *
 * All catalog entries are read-only; "Save to my recipes" makes a copy.
 */

import { BUNDLED } from './bundled.ts'
import fxw from './fxw.json'
import { registerKelvin, type Recipe } from './recipe.ts'
import type { Dict } from '../i18n/index.ts'

/** The "vibes" you can search/filter by */
export const VIBES = [
  'warm', 'cool', 'vintage', 'soft', 'punchy', 'muted', 'grainy',
  'bw', 'cinematic', 'night', 'portrait', 'slide', 'summer', 'winter',
] as const
export type Vibe = typeof VIBES[number]

export const vibeLabel = (v: Vibe) => `vibe.${v}` as keyof Dict

export interface CatalogRecipe {
  /** Id used in URLs: "b:<key>" */
  key: string
  name: string
  recipe: Recipe
  vibes: Vibe[]
  source: 'filmlab' | 'fxw' | 'community'
  /** Who made it (community recipes) */
  author?: string
  /** Original page (Fuji X Weekly only) */
  url?: string
  /** Sensor generation the recipe was made for */
  sensor: 'V' | 'IV'
  /** Shooting tips that are not part of a recipe (exposure, ISO, toning) */
  tips?: { ev?: string; iso?: string; mono?: string }
  /** Own short description (FilmLab recipes only) */
  note?: { de: string; en: string }
}

interface FxwEntry {
  key: string; name: string; sensor: 'V' | 'IV'; url: string
  recipe: Recipe; vibes: Vibe[]; tips: { ev?: string; iso?: string; mono?: string }
}

/** Vibes for FilmLab's own recipes (hand-picked) */
const OWN_VIBES: Record<string, Vibe[]> = {
  'olive-grove': ['warm', 'summer', 'soft'],
  'paper-lantern': ['punchy', 'vintage', 'grainy', 'warm'],
  'harbor-fog': ['cool', 'soft', 'muted', 'cinematic'],
  'kiosk-summer': ['warm', 'vintage', 'summer'],
  'night-tram': ['night', 'cool', 'grainy', 'cinematic'],
  'graphite': ['bw', 'grainy', 'punchy'],
  'sunday-slide': ['slide', 'punchy'],
  'linen': ['portrait', 'soft'],
}

/**
 * Recipes shared by photographers elsewhere (e.g. on social media), typed in
 * from the settings they published. Only the settings, credited to the author.
 */
const COMMUNITY: CatalogRecipe[] = [
  {
    // Shared by @clockwise_yvr on TikTok as "Fujifilm recipe for snow", shot on an X100VI
    key: 'clockwise-alpine', name: 'Clockwise Alpine', source: 'community', author: '@clockwise_yvr (TikTok)',
    sensor: 'V', vibes: ['winter', 'soft'],
    note: {
      de: 'Für Schnee und Winterlandschaften: helle, luftige Weißtöne mit kräftigen Farben.',
      en: 'For snow and winter landscapes: bright, airy whites with rich colors.',
    },
    recipe: {
      filmSimulation: 0x11, // Classic Neg.
      exposure: 0, dynamicRange: 400, dRangePriority: 'off',
      whiteBalance: 0x0002, wbColorTemp: 5500, wbShiftR: -1, wbShiftB: -3,
      highlight: -1, shadow: -1.5, color: 4, sharpness: -2, noiseReduction: -4, clarity: 0,
      grain: 'weak', grainSize: 'small', colorChrome: 'strong', colorChromeBlue: 'weak',
    },
  },
]

export const CATALOG: CatalogRecipe[] = [
  ...BUNDLED.map(b => ({
    key: b.key, name: b.name, recipe: b.recipe, vibes: OWN_VIBES[b.key] ?? [],
    source: 'filmlab' as const, sensor: 'V' as const, note: b.note,
  })),
  ...COMMUNITY,
  ...(fxw as FxwEntry[]).map(e => ({
    key: e.key, name: e.name, recipe: e.recipe,
    // 'winter' is newer than the imported data: tag by name (Winter, Snow, Alpine …)
    vibes: /winter|snow|alpine|ski|frost|ice\b/i.test(e.name) ? [...e.vibes, 'winter' as Vibe] : e.vibes,
    source: 'fxw' as const, url: e.url, sensor: e.sensor, tips: e.tips,
  })),
]

const byKey = new Map(CATALOG.map(c => [c.key, c]))
export function catalogEntry(key: string): CatalogRecipe | undefined {
  return byKey.get(key)
}

// Make sure the editor offers every color temperature a catalog recipe uses
registerKelvin(CATALOG.map(c => c.recipe.wbColorTemp))
