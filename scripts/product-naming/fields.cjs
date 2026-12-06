'use strict';

// Display text only. Keys, URLs, titlePath, associations and hashes are excluded.
// Contracts retrieved through CDS MCP on 2026-12-04; verify against the loaded
// model at export time so a schema change fails visibly rather than skipping data.
const NS = 'com.sap.developers.ims';
const owned = [
  ['HomepageShelves', ['title', 'description', 'tagline', 'whyItMatters']],
  ['VerbDefinitions', ['label', 'tagline', 'whyItMatters']],
  ['ShelfDefinitions', ['label', 'tagline', 'whyItMatters']],
  ['HomepageForYouCandidates', ['title', 'description']],
  ['HomepageFeaturedTopics', ['displayTitle', 'notes']],
  ['Tags', ['label']],
  ['Categories', ['label', 'seedDescription']],
  ['Concepts', ['name', 'description']],
  ['ChannelCollections', ['title', 'intro']],
  ['Missions', ['title', 'description']],
  ['Groups', ['title', 'description']],
];
const external = [
  ['Channels', ['name', 'purpose', 'notes', 'editorialNote']],
  ['Advocates', ['title', 'bio']],
  ['Events', ['name', 'description']],
  ['CommunityBlogPosts', ['title', 'descriptionSnippet']],
  ['external.LearningJourneys', ['title', 'description']],
  ['external.BlogPosts', ['title', 'excerpt']],
  ['external.DiscoveryMissions', ['title', 'description']],
  ['external.Videos', ['title', 'description']],
  ['external.ApiDocs', ['title', 'description']],
  ['external.Samples', ['title', 'description']],
  ['external.HelpDocs', ['title', 'description', 'section']],
  ['external.CommunityEvents', ['title', 'description']],
];
const AUDIT_MAP = [
  ...owned.map(([entity, textFields]) => ({ entity: `${NS}.${entity}`, keyField: 'ID', textFields, ownership: 'owned' })),
  ...external.map(([entity, textFields]) => ({ entity: `${NS}.${entity}`, keyField: 'ID', textFields, ownership: 'external' })),
  { entity: `${NS}.ConceptAliases`, keyField: 'ID', textFields: ['alias'], ownership: 'alias' },
];
module.exports = { AUDIT_MAP };
