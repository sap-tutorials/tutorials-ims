// Minimal Horizon-only (`sap_horizon` + `sap_horizon_dark`) UI5 asset registration.
import { registerThemePropertiesLoader } from '@ui5/webcomponents-base/dist/asset-registries/Themes.js';
import { initHorizonTheme } from './lib/theme';

const HORIZON_THEMES = ['sap_horizon', 'sap_horizon_dark'] as const;

for (const theme of HORIZON_THEMES) {
  registerThemePropertiesLoader('@ui5/webcomponents-theming', theme, async () =>
    theme === 'sap_horizon_dark'
      ? (
          await import(
            '@ui5/webcomponents-theming/dist/generated/assets/themes/sap_horizon_dark/parameters-bundle.css.json'
          )
        ).default
      : (
          await import(
            '@ui5/webcomponents-theming/dist/generated/assets/themes/sap_horizon/parameters-bundle.css.json'
          )
        ).default
  );
  registerThemePropertiesLoader(
    '@ui5/webcomponents',
    theme,
    async () =>
      theme === 'sap_horizon_dark'
        ? (
            await import(
              '@ui5/webcomponents/dist/generated/assets/themes/sap_horizon_dark/parameters-bundle.css.json'
            )
          ).default
        : (
            await import(
              '@ui5/webcomponents/dist/generated/assets/themes/sap_horizon/parameters-bundle.css.json'
            )
          ).default,
    'host'
  );
  registerThemePropertiesLoader(
    '@ui5/webcomponents-fiori',
    theme,
    async () =>
      theme === 'sap_horizon_dark'
        ? (
            await import(
              '@ui5/webcomponents-fiori/dist/generated/assets/themes/sap_horizon_dark/parameters-bundle.css.json'
            )
          ).default
        : (
            await import(
              '@ui5/webcomponents-fiori/dist/generated/assets/themes/sap_horizon/parameters-bundle.css.json'
            )
          ).default,
    'host'
  );
}

initHorizonTheme();
