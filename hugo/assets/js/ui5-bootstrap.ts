// UI5 Web Components bootstrap (U0)
// Selective imports keep the bundle tight; the Hugo js.Build pipeline tree-shakes the rest.
// See improvements.md "U0" for scope.
import { setTheme } from "@ui5/webcomponents-base/dist/config/Theme.js";
import { attachBoot } from "@ui5/webcomponents-base/dist/Boot.js";

// U14/U15/U16: skeletons, lightbox, and mission-side-nav CSS are delivered via
// fingerprinted <link>s in hugo/layouts/partials/head.html — NOT imported here.
// This file is built by Hugo's js.Build (esbuild), which has no CSS-injection
// step (unlike the hugo-apps Vite build's vite-plugin-css-injected-by-js), so a
// `import "../css/foo.css"` here inlines the CSS as a dead string that never
// applies. Do not re-add such imports; add a <link> in head.html instead.

// Register THEME assets only (light + dark) — deliberately NOT the blanket
// `@ui5/webcomponents/dist/Assets.js` / `-fiori/dist/Assets.js`.
//
// The blanket Assets.js transitively imports:
//   - @ui5/webcomponents-localization/dist/Assets.js  → CLDR date/number data
//     for 76 locales (~11 MB), and
//   - all-locale i18n message bundles (~2.5 MB, 57 locales).
// Both loaders are authored to lazy-load one locale at runtime via dynamic
// import(), but Hugo's js.Build runs esbuild with splitting DISABLED, so every
// per-locale branch is inlined statically — shipping ~13 MB of locale data on
// EVERY page. This site imports no date/calendar/number components (no
// DatePicker/Calendar/DateTimePicker), so CLDR is pure dead weight, and the
// site is English-first, so the non-English message bundles are unused
// (components fall back to their compiled English default texts).
//
// U17: Instead of the stock Themes.js files (which register all 10 themes via
// dynamic import() in a switch — sap_fiori_3*, sap_horizon_auto/hcb/hcw/hc_auto
// in addition to the two we need), we register only sap_horizon and
// sap_horizon_dark directly. Since esbuild (Hugo js.Build) has splitting
// DISABLED, all dynamic import() branches in Themes.js are inlined statically,
// pulling in all 10 theme JSON files across 3 packages (~1.8 MB raw) even
// though setTheme() here only ever passes "sap_horizon" or "sap_horizon_dark".
// This site's head.html script resolves OS dark/light preference synchronously
// before this module evaluates, so the two-value domain is the full domain.
//
// Measured reduction: ~1.4 MB fewer theme JSON bytes inlined per page.
// Measured bundle: 16.25 MB → 3.48 MB (locale removal, U0) → ~2.1 MB (U17).
//
// If HCB/HCW or sap_fiori_3 are ever needed, add their entries here — the
// pattern is: registerThemePropertiesLoader(pkg, name, () => import(jsonPath)).
import { registerThemePropertiesLoader } from "@ui5/webcomponents-base/dist/asset-registries/Themes.js";
// @ui5/webcomponents-theming — base CSS custom properties (SAP Horizon palette).
registerThemePropertiesLoader(
  "@ui5/webcomponents-theming", "sap_horizon",
  async () => (await import("@ui5/webcomponents-theming/dist/generated/assets/themes/sap_horizon/parameters-bundle.css.json")).default
);
registerThemePropertiesLoader(
  "@ui5/webcomponents-theming", "sap_horizon_dark",
  async () => (await import("@ui5/webcomponents-theming/dist/generated/assets/themes/sap_horizon_dark/parameters-bundle.css.json")).default
);
// @ui5/webcomponents — component-level design tokens ("host" target = shadow DOM :host).
registerThemePropertiesLoader(
  "@ui5/webcomponents", "sap_horizon",
  async () => (await import("@ui5/webcomponents/dist/generated/assets/themes/sap_horizon/parameters-bundle.css.json")).default,
  "host"
);
registerThemePropertiesLoader(
  "@ui5/webcomponents", "sap_horizon_dark",
  async () => (await import("@ui5/webcomponents/dist/generated/assets/themes/sap_horizon_dark/parameters-bundle.css.json")).default,
  "host"
);
// @ui5/webcomponents-fiori — Fiori-specific design tokens ("host" target).
registerThemePropertiesLoader(
  "@ui5/webcomponents-fiori", "sap_horizon",
  async () => (await import("@ui5/webcomponents-fiori/dist/generated/assets/themes/sap_horizon/parameters-bundle.css.json")).default,
  "host"
);
registerThemePropertiesLoader(
  "@ui5/webcomponents-fiori", "sap_horizon_dark",
  async () => (await import("@ui5/webcomponents-fiori/dist/generated/assets/themes/sap_horizon_dark/parameters-bundle.css.json")).default,
  "host"
);

import "@ui5/webcomponents/dist/Avatar.js";
import "@ui5/webcomponents/dist/MessageStrip.js";
import "@ui5/webcomponents/dist/Popover.js";
import "@ui5/webcomponents/dist/Toast.js";
import "@ui5/webcomponents/dist/Button.js";
import "@ui5/webcomponents/dist/Input.js";
import "@ui5/webcomponents/dist/List.js";
import "@ui5/webcomponents/dist/ListItemStandard.js";
import "@ui5/webcomponents/dist/TabContainer.js";
import "@ui5/webcomponents/dist/Tab.js";
import "@ui5/webcomponents/dist/RadioButton.js";
// [#1740] Multi-select quiz answers render as <ui5-checkbox> in the
// validation island. Without this registration the element renders as an
// inert unknown tag and the learner cannot tick any box.
import "@ui5/webcomponents/dist/CheckBox.js";
import "@ui5/webcomponents/dist/RatingIndicator.js";
import "@ui5/webcomponents/dist/ProgressIndicator.js";
import "@ui5/webcomponents/dist/Dialog.js";
import "@ui5/webcomponents/dist/BusyIndicator.js";
import "@ui5/webcomponents/dist/TextArea.js";
import "@ui5/webcomponents/dist/Title.js";
// Tutorial preferences popover (header.html) — uses ui5-switch for toggles.
// Without this, the switches render as empty <ui5-switch> with no visible
// control, which is why the popover looked unresponsive. Issue: header
// "Tutorial preferences" with no way to flip anything.
import "@ui5/webcomponents/dist/Switch.js";

// Issue #173: registers <ui5-segmented-button> + <ui5-segmented-button-item>
// for the global OS picker on tutorials with OS-conditional content.
import "@ui5/webcomponents/dist/SegmentedButton.js";
import "@ui5/webcomponents/dist/SegmentedButtonItem.js";
// /me page (MyCompletions + LearningPreferences islands, PR #172). These MUST
// be registered here, not from hugo-apps/src/me/main.ts — see comment in that
// file. Direct imports from a Vite island entry pull a second copy of UI5 into
// the island bundle with its own module-scoped Theme state, leaving the island
// stuck on light theme regardless of setTheme() calls in this bootstrap. The
// "dark-on-dark text on /me/" symptom that PR #575 / #627 tried to fix.
import "@ui5/webcomponents/dist/Select.js";
import "@ui5/webcomponents/dist/Option.js";
import "@ui5/webcomponents/dist/Label.js";
import "@ui5/webcomponents/dist/Text.js";
// /me page (#566) — three collapsible ui5-panels wrap LearningPreferences,
// RecentActivity, and AllCompletions. MUST be registered here, not from
// hugo-apps/src/me/main.ts (see [feedback_ui5_duplicate_bundle_kills_settheme]).
import "@ui5/webcomponents/dist/Panel.js";
import "@ui5/webcomponents-fiori/dist/Timeline.js";
import "@ui5/webcomponents-fiori/dist/TimelineItem.js";
import "@ui5/webcomponents-fiori/dist/ShellBar.js";
import "@ui5/webcomponents-fiori/dist/ShellBarItem.js";
import "@ui5/webcomponents-fiori/dist/Wizard.js";
import "@ui5/webcomponents-fiori/dist/IllustratedMessage.js";
// Issue #548: alerts notification popover.
import "@ui5/webcomponents-fiori/dist/NotificationListItem.js";
import "@ui5/webcomponents-fiori/dist/illustrations/NoNotifications.js";
import "@ui5/webcomponents-fiori/dist/SideNavigation.js";
import "@ui5/webcomponents-fiori/dist/SideNavigationItem.js";
import "@ui5/webcomponents-fiori/dist/SideNavigationSubItem.js";

// U7 illustrations — each is a separate side-effect import (default is BeforeSearch).
import "@ui5/webcomponents-fiori/dist/illustrations/PageNotFound.js";
import "@ui5/webcomponents-fiori/dist/illustrations/NoData.js";
import "@ui5/webcomponents-fiori/dist/illustrations/NoFilterResults.js";
// Themed error pages: 403 uses tnt/Lock, 502 uses UnableToLoad.
import "@ui5/webcomponents-fiori/dist/illustrations/tnt/Lock.js";
import "@ui5/webcomponents-fiori/dist/illustrations/UnableToLoad.js";

import "@ui5/webcomponents-icons/dist/menu2.js";
import "@ui5/webcomponents-icons/dist/share-2.js";
import "@ui5/webcomponents-icons/dist/da.js";
import "@ui5/webcomponents-icons/dist/question-mark.js";
// Shellbar items rendered on every page (search, preferences) — without these,
// UI5 logs "No loader registered for the SAP-icons-v5 icons collection". Issue #104.
import "@ui5/webcomponents-icons/dist/search.js";
import "@ui5/webcomponents-icons/dist/action-settings.js";
// Browse shellbar item (PR #174). Without this, the item renders an empty
// slot in the header — the button container is allocated but the icon glyph
// fails to paint and UI5 logs "Required icon is not registered".
import "@ui5/webcomponents-icons/dist/bbyd-active-sales.js";
// Developer Advocates nav item — icon="employee" in header.html's
// #sb-nav-popover ui5-list. Without this, the row glyph is empty and the
// check-icon-imports postbuild guard fails. Same class of "missing UI5
// registration" symptom this PR's primary fix addresses.
import "@ui5/webcomponents-icons/dist/employee.js";
// Icons referenced from Vue islands (cmd-palette, MyCompletions, code-check). Imported here so
// they share the main bootstrap's icon registry rather than each island re-registering.
import "@ui5/webcomponents-icons/dist/accept.js";
import "@ui5/webcomponents-icons/dist/play.js"; // /me Recent Activity in-progress ("resume") items (#2146)
import "@ui5/webcomponents-icons/dist/home.js";
import "@ui5/webcomponents-icons/dist/palette.js";
import "@ui5/webcomponents-icons/dist/arrow-right.js";
import "@ui5/webcomponents-icons/dist/bell.js";
import "@ui5/webcomponents-icons/dist/person-placeholder.js";
import "@ui5/webcomponents-icons/dist/dark-mode.js";
import "@ui5/webcomponents-icons/dist/light-mode.js";
import "@ui5/webcomponents-icons/dist/course-book.js";
// Knowledge Graph shellbar nav item — icon="org-chart" added in #726 KG
// public reader cutover. Caught by the postbuild check-icon-imports guard
// (#713 wired it into CI). Without this import the menu row's glyph slot
// is allocated but never paints.
import "@ui5/webcomponents-icons/dist/org-chart.js";
// API top-nav popover item — icon="command-line-interfaces". Same "glyph
// slot painted blank" symptom as org-chart above when the import is missing.
import "@ui5/webcomponents-icons/dist/command-line-interfaces.js";
import "@ui5/webcomponents-icons/dist/flight.js";
import "@ui5/webcomponents-icons/dist/sys-monitor.js";
import "@ui5/webcomponents-icons/dist/complete.js";
// Top-nav popover items added in PR #567 (Devtoberfest + Admin UI). Without
// these the browser console logs:
//   "Required icon is not registered. You can either import the icon as a
//    module ... '@ui5/webcomponents-icons/dist/course-program.js'"
// and the two list items render with an empty icon slot. Confirmed live on
// DEV approuter 2026-06-23 via Playwright console capture.
import "@ui5/webcomponents-icons/dist/course-program.js";
import "@ui5/webcomponents-icons/dist/settings.js";
import "@ui5/webcomponents-icons/dist/copy.js";
import "@ui5/webcomponents-icons/dist/discussion-2.js";
import "@ui5/webcomponents-icons/dist/write-new-document.js";
import "@ui5/webcomponents-icons/dist/email.js";
import "@ui5/webcomponents-icons/dist/post.js";
import "@ui5/webcomponents-icons/dist/customer-and-contacts.js";
// Verb tile + shellbar menu icons (homepage refinement, spec 2026-06-28).
// Callsites: hugo/layouts/partials/header.html shellbar list + the
// hugo/layouts/partials/homepage/verb-spine.html (dict … "icon" "<name>")
// block that drives <ui5-icon name="{{ $vIcon }}"> at render time.
// Without these imports the icon slots paint but the glyph never
// renders — silent UX regression.
import "@ui5/webcomponents-icons/dist/learning-assistant.js";
import "@ui5/webcomponents-icons/dist/developer-settings.js";
import "@ui5/webcomponents-icons/dist/chain-link.js";
// MODEL verb (#1029) — homepage tile + top-nav dropdown row + verb-page
// header render `<ui5-icon name="database">`. Missed on the #1038 rollout
// because the icon-imports guard was scoped to `dict "icon" "…"` and
// verb-spine.html uses `dict "iconName" "…"`; guard widened in this PR.
import "@ui5/webcomponents-icons/dist/database.js";
import "@ui5/webcomponents-icons/dist/favorite.js";
import "@ui5/webcomponents-icons/dist/unfavorite.js";
// (#1039) Shelf-section pictograms rendered by hugo/layouts/verb/list.html
// on the four shelves (Start here → learning-assistant, above; Reference
// → document; Tools & samples → wrench; Keep current → newspaper). Values
// are editable in the ShelfDefinitions admin app, so an editor can pick
// any registered Fiori glyph — additional names may need registrations
// here on the same "silent glyph miss" pattern as the verb tiles above.
import "@ui5/webcomponents-icons/dist/document.js";
import "@ui5/webcomponents-icons/dist/wrench.js";
import "@ui5/webcomponents-icons/dist/newspaper.js";
// U12: reader-mode toggle in shellbar (documents → decline on activation).
import "@ui5/webcomponents-icons/dist/documents.js";
import "@ui5/webcomponents-icons/dist/decline.js";

// U15: lightbox toolbar icons.
import "@ui5/webcomponents-icons/dist/zoom-in.js";
import "@ui5/webcomponents-icons/dist/zoom-out.js";
import "@ui5/webcomponents-icons/dist/navigation-left-arrow.js";
import "@ui5/webcomponents-icons/dist/navigation-right-arrow.js";
import "@ui5/webcomponents-icons/dist/reset.js";
import "@ui5/webcomponents-icons/dist/download.js";
// #3476 Joule Memory (/me/#joule-memory) action icons.
import "@ui5/webcomponents-icons/dist/add.js";
import "@ui5/webcomponents-icons/dist/edit.js";
import "@ui5/webcomponents-icons/dist/delete.js";

// ui5-popover placement arrows. Even with `hide-arrow`, the component
// still resolves these by name on first render — without them, console
// shows "Required icon is not registered" + "No loader registered for
// the SAP-icons-v5 icons collection". Issue: tutorial-prefs popover.
import "@ui5/webcomponents-icons/dist/navigation-up-arrow.js";
import "@ui5/webcomponents-icons/dist/navigation-down-arrow.js";

// U8: cross-block selection sync for {{< codetabs >}}.
import "./codetabs";

// Issue #173: global OS picker for tutorials with OS-conditional content.
// Self-bootstraps; init() short-circuits when neither [data-os-picker] nor
// [data-os-options] is present, so the cost on non-OS pages is just one
// bundled import.
import "./os-toggle";

// U9: inline glossary tooltips.
import "./glossary";

// U11: reading-progress bar + step scrollspy. Gated on DOM presence —
// safely no-ops on pages without .tutorial-steps / .tutorial-step.
import "./reading-progress";

// U15: image lightbox. Self-bootstraps; safe no-op when #image-lightbox is missing.
import "./lightbox";

// U14: full-page navigation progress bar. Self-bootstraps; safe no-op when
// the #nav-progress element is missing (i.e. partial not rendered).
import "./nav-progress";

// U16: mission side-nav hydration + group expand persistence. Gated on [data-mission-nav].
import "./mission-side-nav";
// Personalized "What's next" rail. Self-bootstraps; safe no-op when [data-recommend-slug] is missing.
import "./recommend";
// View Transitions + scroll-driven animations. Self-bootstraps; safe no-op when APIs missing.
import "./view-transitions";
// mission-side-nav.css is delivered via a <link> in head.html (see note at top).

const root = document.documentElement;

function currentTheme(): "sap_horizon" | "sap_horizon_dark" {
  return root.dataset.theme === "dark" ? "sap_horizon_dark" : "sap_horizon";
}

// Race fix (issue: dark text on dark background on /me/): the pre-paint script
// in head.html sets html[data-theme=dark] synchronously in <head>, so the
// MutationObserver below never fires for the initial paint. Meanwhile Vue
// islands (e.g. me.js) <script type="module"> tags above this file import UI5
// components like ui5-title / ui5-switch which register themselves BEFORE this
// bootstrap module's top-level evaluates. Those components read the default
// "sap_horizon" (light) theme and render with light --sapTextColor values
// hardcoded in their shadow-DOM CSS — even though the document-level CSS
// variables are correct. Calling setTheme() once at module-eval ALSO loses
// the race because UI5's setTheme is synchronous against the registration
// order at call-time only. The defensive fix: call setTheme on every
// microtask we can think of — at module-eval, after the current event loop
// tick, on DOMContentLoaded, and after first paint. Each call retroactively
// restyles every registered component, so any island that has already booted
// gets correctly themed. Cost is negligible (setTheme is idempotent and only
// triggers a real re-style when the theme actually changes vs cached state).
setTheme(currentTheme());
queueMicrotask(() => setTheme(currentTheme()));
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => setTheme(currentTheme()), { once: true });
} else {
  requestAnimationFrame(() => setTheme(currentTheme()));
}

const observer = new MutationObserver(() => setTheme(currentTheme()));
observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "class"] });

// ---------------------------------------------------------------------------
// Boot-order theme heal (dark-mode regression, 2026-08-21).
//
// A UI5-using island (e.g. tutorial-prefs, which mounts a Vue popover rendering
// <ui5-switch>/<ui5-button>/…) can boot UI5 Web Components with the DEFAULT
// light "sap_horizon" theme BEFORE this bootstrap's setTheme('sap_horizon_dark')
// above runs. UI5's setTheme then no-ops on its internal `curTheme === theme`
// guard, so the light base palette stays applied (UI5 injects it into
// document.adoptedStyleSheets, which outranks our static dark <link> CSS for any
// token sap-horizon-dark.css does not override) → dark mode renders with light
// tokens ("off / hard to read") until a manual light→dark toggle forces a real
// re-application. The setTheme() retries above cannot fix it: once curTheme is
// the desired value the guard blocks every subsequent same-value call.
//
// Whichever island wins the boot race, UI5 boots exactly once. After boot, read
// the theme UI5 ACTUALLY applied and, if it disagrees with the desired theme,
// force one real re-application by flipping through the other theme and back
// (a same-value setTheme is a no-op, so we must go via the other value). The
// intermediate theme equals the already-wrong applied theme, so this adds no
// visible flash; in the healthy (correctly-applied) case the check is a no-op.

// Relative luminance of a #hex / rgb() color, 0..1. Theme-agnostic so it
// survives UI5 palette hex changes across versions (dark bg → low luminance).
function colorLuminance(c: string): number | null {
  c = c.trim();
  let r: number, g: number, b: number;
  const hex = c.match(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    r = parseInt(h.slice(0, 2), 16);
    g = parseInt(h.slice(2, 4), 16);
    b = parseInt(h.slice(4, 6), 16);
  } else {
    const m = c.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i);
    if (!m) return null;
    r = +m[1]; g = +m[2]; b = +m[3];
  }
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

// Read --sapBackgroundColor from UI5's runtime-injected base-theme stylesheet in
// document.adoptedStyleSheets. NOT the static <link> CSS — that always reflects
// the desired theme (via html.dark) and would mask the bug.
function appliedBaseBackground(): string | null {
  for (const sheet of (document.adoptedStyleSheets || [])) {
    try {
      for (const rule of sheet.cssRules) {
        const m = rule.cssText.match(/--sapBackgroundColor:\s*([^;]+)/);
        if (m) return m[1];
      }
    } catch {
      /* constructed/cross-origin sheet — skip */
    }
  }
  return null;
}

function healThemeIfMisapplied(): void {
  const desired = currentTheme();
  const bg = appliedBaseBackground();
  if (bg === null) return;
  const lum = colorLuminance(bg);
  if (lum === null) return;
  const appliedIsDark = lum < 0.5;
  const desiredIsDark = desired === "sap_horizon_dark";
  if (appliedIsDark === desiredIsDark) return; // already correct — no-op, no flash
  const other = desired === "sap_horizon_dark" ? "sap_horizon" : "sap_horizon_dark";
  // Chain (not fire-and-forget) so the desired theme's applyTheme runs LAST and
  // deterministically wins the async property injection.
  Promise.resolve(setTheme(other)).then(() => setTheme(desired));
}

attachBoot(() => {
  healThemeIfMisapplied();
  // An island may mount + boot-apply a frame or two after boot resolves; re-check.
  requestAnimationFrame(healThemeIfMisapplied);
  setTimeout(healThemeIfMisapplied, 250);
});
