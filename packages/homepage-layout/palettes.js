// packages/homepage-layout/palettes.js
//
// Approved SAP Fiori Horizon & SAP Joule visual palette tokens for Homepage
// and Verb Hub hero banners & announcement strips (#3474).
//
// Design rule (strict):
//   - Only approved SAP Blues, Horizon neutral surfaces, and Joule Purple/Pink
//     gradients are permitted.
//   - Freeform hex pickers and legacy SAP gold/yellow/amber tokens (#F0AB00,
//     #E38B16, --sapAccentColor1, gold, yellow, amber) are explicitly rejected.

import { z } from 'zod';

export const HERO_THEME_TOKENS = Object.freeze([
  'sap-horizon-default',
  'sap-blue-deep',
  'sap-sapphire-blue-pink',
  'joule-purple-gradient',
  'joule-magenta-aurora',
  'sap-slate-subtle',
]);

export const HeroThemeTokenSchema = z.enum(HERO_THEME_TOKENS);

/**
 * Approved SAP palette definitions keyed by token.
 * Paired light + dark mode gradients follow docs/developers/reference/theme-variants.md
 * (`[data-hp-theme="<token>"]` and `[data-hp-theme="<token>"][data-dark]`).
 */
export const HERO_PALETTES = Object.freeze({
  'sap-horizon-default': Object.freeze({
    token: 'sap-horizon-default',
    label: 'SAP Horizon Default',
    description: 'Clean SAP Fiori Horizon surface with SAP Brand Blue accent.',
    family: 'horizon-neutral',
    isDarkSurface: false,
    lightBackground: 'var(--sapBackgroundColor, #F5F6F7)',
    darkBackground: 'var(--sapBackgroundColor, #12171C)',
    lightTextColor: 'var(--sapTextColor, #1D2D3E)',
    darkTextColor: 'var(--sapTextColor, #EAECEE)',
    accentColor: '#0070F2',
    swatchCss: 'linear-gradient(135deg, #FFFFFF 0%, #EAF3FC 65%, #0070F2 100%)',
  }),
  'sap-blue-deep': Object.freeze({
    token: 'sap-blue-deep',
    label: 'SAP Deep Blue',
    description: 'Signature SAP Brand Blue gradient for flagship developer announcements.',
    family: 'sap-blue',
    isDarkSurface: true,
    lightBackground: 'linear-gradient(135deg, #1B90FF 0%, #0070F2 45%, #002A86 100%)',
    darkBackground: 'linear-gradient(135deg, #002A86 0%, #00144A 60%, #0A0030 100%)',
    lightTextColor: '#FFFFFF',
    darkTextColor: '#F5F9FF',
    accentColor: '#1B90FF',
    swatchCss: 'linear-gradient(135deg, #1B90FF 0%, #0070F2 45%, #002A86 100%)',
  }),
  'sap-sapphire-blue-pink': Object.freeze({
    token: 'sap-sapphire-blue-pink',
    label: 'SAP Sapphire Blue-Pink',
    description: 'SAP Sapphire event gradient blending SAP Blue into vibrant magenta.',
    family: 'sap-blue',
    isDarkSurface: true,
    lightBackground: 'linear-gradient(135deg, #1B90FF 0%, #0070F2 50%, #C850C0 100%)',
    darkBackground: 'linear-gradient(135deg, #002A86 0%, #00144A 55%, #6B0080 100%)',
    lightTextColor: '#FFFFFF',
    darkTextColor: '#F5F9FF',
    accentColor: '#C850C0',
    swatchCss: 'linear-gradient(135deg, #1B90FF 0%, #0070F2 50%, #C850C0 100%)',
  }),
  'joule-purple-gradient': Object.freeze({
    token: 'joule-purple-gradient',
    label: 'SAP Joule Purple',
    description: 'Official SAP Joule brand gradient for Business AI and agentic spotlights.',
    family: 'joule-purple',
    isDarkSurface: true,
    lightBackground: 'linear-gradient(135deg, #5D36FF 0%, #7B42F0 40%, #A100C2 100%)',
    darkBackground: 'linear-gradient(135deg, #2A1066 0%, #4B1A8A 40%, #6B0080 100%)',
    lightTextColor: '#FFFFFF',
    darkTextColor: '#F7F2FF',
    accentColor: '#5D36FF',
    swatchCss: 'linear-gradient(135deg, #5D36FF 0%, #7B42F0 40%, #A100C2 100%)',
  }),
  'joule-magenta-aurora': Object.freeze({
    token: 'joule-magenta-aurora',
    label: 'Joule Magenta Aurora',
    description: 'High-contrast Joule violet-to-magenta aurora for major AI launches.',
    family: 'joule-purple',
    isDarkSurface: true,
    lightBackground: 'linear-gradient(135deg, #4720E0 0%, #892CDC 50%, #D62AD0 100%)',
    darkBackground: 'linear-gradient(135deg, #1E0B4D 0%, #431273 50%, #7A1178 100%)',
    lightTextColor: '#FFFFFF',
    darkTextColor: '#FDF2FF',
    accentColor: '#D62AD0',
    swatchCss: 'linear-gradient(135deg, #4720E0 0%, #892CDC 50%, #D62AD0 100%)',
  }),
  'sap-slate-subtle': Object.freeze({
    token: 'sap-slate-subtle',
    label: 'SAP Slate Subtle',
    description: 'Low-chroma developer slate wash for technical hubs and reference banners.',
    family: 'horizon-neutral',
    isDarkSurface: false,
    lightBackground: 'linear-gradient(135deg, #EAF3FC 0%, #F5F6F7 100%)',
    darkBackground: 'linear-gradient(135deg, #172330 0%, #12171C 100%)',
    lightTextColor: 'var(--sapTextColor, #1D2D3E)',
    darkTextColor: 'var(--sapTextColor, #EAECEE)',
    accentColor: '#0070F2',
    swatchCss: 'linear-gradient(135deg, #EAF3FC 0%, #F5F6F7 100%)',
  }),
});

export const HERO_PALETTE_LIST = Object.freeze(
  HERO_THEME_TOKENS.map((token) => HERO_PALETTES[token]),
);

/**
 * Legacy / off-brand tokens explicitly rejected by the visual guardrail.
 */
export const DISALLOWED_LEGACY_THEME_RE =
  /(?:gold|yellow|amber|#f0ab00|#e38b16|--sapaccentcolor1)/i;

const APPROVED_SET = new Set(HERO_THEME_TOKENS);

/**
 * @param {unknown} token
 * @returns {boolean}
 */
export function isApprovedHeroTheme(token) {
  return typeof token === 'string' && APPROVED_SET.has(token);
}

/**
 * @param {unknown} token
 * @returns {boolean}
 */
export function isLegacyDisallowedTheme(token) {
  return typeof token === 'string' && DISALLOWED_LEGACY_THEME_RE.test(token);
}

/**
 * @param {string} token
 */
export function getHeroPalette(token) {
  return APPROVED_SET.has(token) ? HERO_PALETTES[token] : HERO_PALETTES['sap-horizon-default'];
}
