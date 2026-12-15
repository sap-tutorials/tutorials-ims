// MUST be imported first in main.tsx before any UI5 React component imports
// so theme metadata, i18n bundles, and CLDR data register before components boot.
import '@ui5/webcomponents-react/dist/Assets.js';
import { initHorizonTheme } from './lib/theme';

initHorizonTheme();
