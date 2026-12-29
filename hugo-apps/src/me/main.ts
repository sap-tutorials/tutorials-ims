import { createApp } from 'vue'
import RecentActivity from './RecentActivity.vue'
import AllCompletions from './AllCompletions.vue'
import LearningPreferences from './LearningPreferences.vue'
import CommunityProfile from './CommunityProfile.vue'
import JouleMemory from './JouleMemory.vue'
import AbapSandbox from './AbapSandbox.vue'

// IMPORTANT: do NOT import "@ui5/webcomponents/*" or "@ui5/webcomponents-fiori/*"
// from this entry. Every UI5 component these islands use is registered in
// hugo/assets/js/ui5-bootstrap.ts and hugo-apps/src/ui5/ui5-me.ts. See
// [feedback_ui5_duplicate_bundle_kills_settheme].
//
// Components used across /me islands (all registered in ui5-bootstrap.ts + ui5-core/ui5-me):
//   Title, Select, Option, MessageStrip, Button, Label, Text, Timeline,
//   TimelineItem, Panel, Avatar, Input, IllustratedMessage, Switch,
//   SegmentedButton, SegmentedButtonItem, Dialog, Toast, ProgressIndicator.

if (document.getElementById('me-recent-activity'))
  createApp(RecentActivity).mount('#me-recent-activity')

if (document.getElementById('me-all-completions'))
  createApp(AllCompletions).mount('#me-all-completions')

if (document.getElementById('me-learning-preferences'))
  createApp(LearningPreferences).mount('#me-learning-preferences')

if (document.getElementById('me-community-profile'))
  createApp(CommunityProfile).mount('#me-community-profile')

if (document.getElementById('me-joule-memory'))
  createApp(JouleMemory).mount('#me-joule-memory')

if (document.getElementById('me-abap-sandbox'))
  createApp(AbapSandbox).mount('#me-abap-sandbox')
