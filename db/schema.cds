using from './provider-principals';
namespace com.sap.developers.ims;

using { managed, cuid } from '@sap/cds/common';
using { com.sap.developers.ims.shared } from './_content-shape';
using from './advocates';
using from './devtoberfest';
using from './homepage';
using from './homepage-layout';
using from './channels';
using from './ktt';
using from './credential-rotation';
using from './sage-releases';
using from './naming';
using from './knowledge-graph-ontology';
using from './developer-memory';

// Sequence-backed business ID for backward compatibility with legacy integer IDs
aspect LegacyKeyed {
  legacyId : Integer @readonly;
}

// Shared fields for all task types
type ExperienceLevel : String(255) enum { beginner; intermediate; advanced; }
type TaskStatus      : String(50)  enum { ACTIVE; INACTIVE; }
type MissionType     : String(20)  enum { SEQUENTIAL; SET; }
type TaskType        : String(20)  enum { TUTORIAL; GROUP; CHECKPOINT; PUZZLE; PETOBERFEST; KTT_LESSON; } // KTT (#KTT) — mostly-fun acronym trainer
type EventType       : String(20)  enum { DEVTOBERFEST; TECHED; CODEJAM; CHALLENGE; OTHER; }
type AttendanceMode  : String(20)  enum { VIRTUAL; IN_PERSON; HYBRID; } // #2370

type Visibility       : String(50) enum { LISTED; UNLISTED; ROLE_GATED; }
type LinkHealthStatus : String(8) enum { UNKNOWN; OK; SLOW; BROKEN; };

// Per-row URL reachability, written by the url-health-check job (#2787).
// linkStatus/lastChecked are job-written; linkStatusOverride is admin-pinned
// to silence false-BROKEN on auth-gated/bot-detecting URLs.
aspect LinkHealth {
  linkStatus         : LinkHealthStatus default 'UNKNOWN' @assert.range;
  lastChecked        : Timestamp;
  linkStatusOverride : LinkHealthStatus @assert.range;
}

aspect TaskBase : cuid, managed, LegacyKeyed {
  title                     : String(255) @mandatory;
  description               : LargeString;
  status                    : TaskStatus @assert.range;
  deletionReason            : String(500);
  primaryTag                : String(255);
  experienceTag             : ExperienceLevel @assert.range;
  averageTimeToComplete     : Integer;
}

@assert.unique.slug: [slug]
entity Tutorials : TaskBase, LinkHealth {
  slug                      : String(255) @mandatory;
  mdFileUrl                 : String(1000);
  featuredOrder             : Integer;
  // Authoritative step count from the parsed tutorial frontmatter, set by
  // publish-content. Used as the denominator in completion-progress math so
  // that step-progress doesn't depend on whichever Step rows happen to exist
  // in the DB at the moment a user clicks "mark complete" (issue #89).
  stepCount                 : Integer;
  // [tutorial-step-pacing] Comma-joined step numbers marked `{optional}` in
  // the source heading (e.g. "2,5"), set by publish-content alongside
  // stepCount. Null/empty when the tutorial has no optional steps. Read by
  // the progress-completion calc in srv/developer-service.js so completion
  // only requires the remaining (non-optional) steps.
  optionalSteps             : String(1000);
  redirectTo                : Association to Tutorials;
  // External redirect target (#2690). Mutually exclusive with redirectTo.
  // Only an https:// URL on the curated SAP host allowlist is accepted
  // (srv/lib/redirect-allowlist.js). Set only on an INACTIVE tutorial.
  redirectUrl               : String(1000);
  steps                     : Composition of many Steps on steps.tutorial = $self;
  tags                      : Association to many TutorialTags on tags.tutorial = $self;
  meta                      : Composition of many TutorialMeta on meta.tutorial = $self;
  contributors              : Composition of many TutorialContributors on contributors.tutorial = $self;
  categories                : Composition of many TutorialCategories on categories.tutorial = $self;
  variables                 : Composition of many TutorialVariables on variables.tutorial = $self;
  author                    : Association to Users;
  visibility                : Visibility default 'LISTED';
}

@assert.unique.slug: [slug]
entity Missions : TaskBase, LinkHealth {
  slug                      : String(255);
  communityMissionId        : String(255);
  // Set when the mission was drafted via promoteCommunityToMission (#917).
  // NULL for hand-authored missions. Distinct from communityMissionId,
  // which is the IMS-legacy community ID from the old CMS import.
  //
  // sourceKgCommunityId retained for diagnostic/audit purposes only —
  // Louvain IDs shuffle across nightly passes, so the "already promoted"
  // filter keys off sourceKgCommunityFingerprint instead: a stable
  // SHA-256 of the sorted tutorial-member slug set that survives
  // Louvain re-runs while the tutorial cluster contents are stable. #985.
  sourceKgCommunityId          : Integer;
  sourceKgCommunityFingerprint : String(64);
  missionType               : MissionType @assert.range;
  // Default false: new and migrated missions are NOT visible until a SuperAdmin
  // toggles published to true. Replaces AEM's role of curating which missions
  // surface on the website. Write-guard at admin-service.js:788. Issue #348.
  published                 : Boolean default false;
  primaryTagRef             : Association to Tags;
  group                     : Association to Groups;
  event                     : Association to Events;
  completionPaths           : Composition of many CompletionPaths on completionPaths.mission = $self;
  tags                      : Composition of many MissionTags on tags.mission = $self;
  categories                : Composition of many MissionCategories on categories.mission = $self;
}

@assert.unique.slug: [slug]
entity Groups : TaskBase, LinkHealth {
  slug                      : String(255);
  // Default false: see Missions.published comment above. Same SuperAdmin
  // write-guard at admin-service.js:788. Issue #348.
  published                 : Boolean default false;
  primaryTagRef             : Association to Tags;
  missions                  : Association to many Missions on missions.group = $self;
  tags                      : Composition of many GroupTags on tags.group = $self;
  items                     : Composition of many GroupPathItems on items.group = $self;
  categories                : Composition of many GroupCategories on categories.group = $self;
}

// Historic slugs preserved when an admin renames a Group/Mission. Used by the
// content-store fallback to emit a 301 to the entity's current slug, so old
// URLs and bookmarks survive renames. Append-only; on slug-reuse the row for
// the reclaimed slug is dropped (whoever owns the slug now wins).
//
// Stored as standalone entities with plain Associations (NOT Compositions),
// because draft-activation rebuilds composition children from the draft side,
// which would wipe rows written by a `before('UPDATE')` hook on the parent.
// See #91 follow-up.
entity GroupSlugRedirects : cuid, managed {
  group                     : Association to Groups;
  slug                      : String(255) @mandatory;
}

entity MissionSlugRedirects : cuid, managed {
  mission                   : Association to Missions;
  slug                      : String(255) @mandatory;
}

@assert.unique.tutorialStep : [tutorial, stepOrder]
entity Steps : TaskBase {
  // tutorial NOT NULL: orphan Step rows (no parent link in IMS_TASK_TO_TASK)
  // were silently inserted by scripts/migrate-from-hana.js with
  // tutorial_ID=NULL + stepOrder=0. HANA's @assert.unique treats NULL=NULL
  // for constraint purposes, so two such orphans violate the unique
  // constraint above. 5 orphans surfaced in DEV on 2026-06-21 blocking
  // the unique-constraint HDI deploy from PR #467. Forcing NOT NULL at
  // schema level makes orphan inserts impossible going forward (the
  // migrator change in scripts/migrate-from-hana.js is belt-and-suspenders
  // — it skips orphans before inserting, but if a future migrator path
  // forgets that, this constraint still rejects at the DB layer).
  tutorial                  : Association to Tutorials not null;
  stepOrder                 : Integer;
  contentHash               : String(64);
}

entity Checkpoints : TaskBase { }

// Issue #644 — Puzzle tasks. layout = public grid+clues JSON; solution = answer
// key JSON, NEVER exposed on a public projection (see PuzzleService).
@assert.unique.slug: [slug]
entity Puzzles : TaskBase {
  slug     : String(255);
  // Author-maintained solving instructions shown on the public puzzle page
  // (issue #1911). Markdown — rendered client-side to sanitized HTML via the
  // shared renderMarkdown helper (markdown-it + DOMPurify). Distinct from the
  // TaskBase `description` (card/listing text): `intro` is on-page guidance.
  intro    : LargeString;
  layout   : LargeString;   // JSON {rows,cols,grid,clues,wordLengths,enumeration,hints}
  solution : LargeString;   // JSON {"r,c":"LETTER"} — SERVER ONLY
}

// Issue: puzzle-designer parity — reusable grid black-square templates.
// blacks = JSON array of [row,col] black-cell coordinates. Built-ins are seeded
// and read-only in the admin UI; author-saved templates are deletable.
entity GridTemplates : cuid, managed {
  name      : String(255) @mandatory;
  rows      : Integer;
  cols      : Integer;
  blacks    : LargeString;   // JSON [[r,c], ...]
  isBuiltin : Boolean default false;
}

@assert.unique.sapId       : [sapId]
@assert.unique.khorosId    : [khorosId]
@assert.unique.githubLogin : [githubLogin]
entity Users : cuid, managed, LegacyKeyed {
  uuid                      : String(36) @mandatory;
  sapId                     : String(255);
  firstName                 : String(255);
  lastName                  : String(255);
  email                     : String(255);
  displayName               : String(255);
  // Khoros (SAP Community) profile linkage — issue #566. khorosId is the
  // stable numeric join key; khorosLogin is the human-readable slug refreshed
  // lazily (Khoros has bulk-renamed slugs before). All 4 nullable; users
  // start unlinked and self-claim via /api/setKhorosLink.
  khorosId                  : String(32);
  khorosLogin               : String(64);
  khorosAvatarUrl           : String(1000);
  khorosLinkedAt            : Timestamp;
  // Login-provider profile picture (#2628) — OIDC `picture` claim: GitHub
  // avatar_url via the shim, or Google/LinkedIn/Hugging Face via IAS attribute
  // mapping. Advisory, not identity; refreshed to the latest value on every
  // login (URLs rotate/re-sign) by refreshUserPicture. Nullable. The Khoros
  // avatar above takes precedence in the UI when the user has linked it.
  pictureUrl                : String(1024);
  // GitHub login (e.g. "jung-thomas") — canonical signal for Tutorials.author
  // resolution at publish time (issue #777 followup). Source: parsed from
  // author_profile URL in tutorial markdown frontmatter. Backfilled from
  // TutorialContributors.login for historical Users. Nullable; null users
  // fall through to the legacy email-based contributor resolution path.
  githubLogin               : String(64);
  taskRecords               : Composition of many TaskRecords on taskRecords.user = $self;
  prizeRecords              : Composition of many PrizeRecords on prizeRecords.user = $self;
  accomplishments           : Composition of many AccomplishmentRecords on accomplishments.user = $self;
  metadata                  : Composition of many UserMetaData on metadata.user = $self;
  environmentTabs           : Composition of many DeveloperEnvironmentTabs on environmentTabs.user = $self;
  // (issuer, subject) identity links — #2552. Durable per-IdP identity so IAS
  // and future social logins resolve without an SAP employee ID. sapId stays an
  // attribute (NGDS-only). Composition so links are managed with the user.
  identities                : Composition of many UserIdentities on identities.user = $self;
  authoredTutorials         : Association to many Tutorials            on authoredTutorials.author = $self;
  tutorialContributions     : Association to many TutorialContributors on tutorialContributions.user = $self;
}

@assert.unique.issuerSubject : [issuer, subject]
entity UserIdentities : cuid, managed {
  user          : Association to Users @mandatory;  // → user_ID FK
  issuer        : String(512) @mandatory;           // JWT `iss`
  subject       : String(255) @mandatory;           // JWT `sub` — stable per-IdP identity
  provider      : String(32);                       // 'sap-id' | 'ias' | 'github' | 'google'
  email         : String(255);                      // email AS SEEN BY THIS IdP (attribute, not key)
  emailVerified : Boolean default false;            // true when written from a login (login proves it)
  linkedAt      : Timestamp;
}

entity TaskRecords : cuid, managed, LegacyKeyed {
  user                      : Association to Users @mandatory;
  taskLegacyId              : Integer;
  // Issue #644 — PUZZLE added as a recordable task type. Persisted column is
  // NVARCHAR(5000); the enum is enforced at the CDS layer (@Common.ValueList
  // dropdowns + admin write-paths) rather than as a DB constraint, so this
  // change requires no .hdbmigrationtable ALTER.
  taskType                  : String enum { TUTORIAL; MISSION; GROUP; STEP; CHECKPOINT; PUZZLE; PETOBERFEST; KTT_LESSON; }; // KTT (#KTT) — mostly-fun acronym trainer
  status                    : String enum { COMPLETED; IN_PROGRESS; SUPERSEDED; };
  progress                  : Integer default 0;
  completionTime            : Int64;
  completionDate            : Timestamp;
  contentLanguage           : String(10);
  siteLanguage              : String(10);
  submissionIdStarted       : UUID;
  submissionIdCompleted     : UUID;
  titleSnapshot             : String(255);
  progressNote              : String(1000);
  event                     : Association to Events;
  attemptNumber             : Integer default 1;        // NEW (issue #600)
}

// Per-user in-progress puzzle grid for cross-device resume (the user's own
// guesses, not answers). One live row per (user, puzzle).
@assert.unique.userPuzzle: [user, puzzle]
entity PuzzleProgress : cuid, managed {
  user          : Association to Users   @mandatory;
  puzzle        : Association to Puzzles @mandatory;
  filledGrid    : LargeString;   // JSON {"r,c":"LETTER"}
  attemptNumber : Integer default 1;
}

@assert.unique.slug: [slug]
entity Petoberfests : TaskBase {
  slug  : String(255) @mandatory;
  intro : LargeString;
}

entity PetSubmissions : cuid, managed {
  petoberfest  : Association to Petoberfests not null;
  user         : Association to Users not null;
  petName      : String(120);
  uploaderName : String(120);
  moderation   : String(12) enum { PENDING; APPROVED; HIDDEN; } default 'PENDING';
  photoDisplay : LargeBinary @Core.MediaType: mimeType;
  photoThumb   : LargeBinary @Core.MediaType: 'image/webp';
  mimeType     : String(40)  @Core.IsMediaType default 'image/webp';
  sizeBytes    : Integer;
  sha256       : String(64);
  uploadedAt   : Timestamp;
}

entity UserMetaData : cuid, LegacyKeyed {
  user                      : Association to Users;
  ![key]                    : String(255);
  value                     : String(2000);
}

// Issue #172 PR 6 — Pilot enablement.
// Typed user profile for branching-condition evaluation. Replaces the master
// spec's "three String columns on UserMetaData" direction (PR 1 reviewer
// mandated a separate entity to avoid overloading the key/value store).
//
// `key user : Association to Users` — one row per user; HANA table PK is
// USER_ID only (no ID column). Canonical lookup:
//   SELECT.one.from(UserLearningPreferences).where({ user_ID: dbUser.ID })
//
// `@assert.range` is kept as model-level documentation / future-proofing if the
// entity is ever exposed for direct OData write. CAP's @assert.range fires only
// at the OData protocol layer, NOT on programmatic CQL writes from action
// handlers — the action handler's enum-validation loop is the actual runtime
// gate (see srv/developer-service.js setLearningPreferences).
//
// Spec: docs/superpowers/specs/2026-06-12-172-pr6-pilot-enablement-design.md §4.1
entity UserLearningPreferences : managed {
  key user       : Association to Users;
  deployment     : String(20) @assert.range enum { cloud; onprem; };
  role           : String(20) @assert.range enum { developer; architect; sysadmin; student; };
  // DEPRECATED (2026-08-07): the "Preferred cloud provider" preference was removed
  // from the UI + service. This column is retained (not dropped) to avoid a
  // destructive ALTER on the live PROD table; it is no longer read or written and
  // stays NULL for new rows. Drop it in a dedicated migration if ever needed.
  // NOTE: intentionally NOT in srv/lib/branch/profile-fields.js PROFILE_VOCAB, so
  // the profile-fields-sync drift guard does not assert this enum.
  cloud          : String(20) @assert.range enum { btp; aws; azure; gcp; alibaba; oracle; ibm; };
  // #1030 — homepage Row 3 events band region preference. Null = never set,
  // client falls through to browser-TZ hint. VIRTUAL/ALL are UI filter modes
  // (never appear on CommunityEvents.region — that column uses UNKNOWN sentinel).
  preferredEventRegion : String(16) @assert.range enum {
                            AMERICAS; EMEA; APJ; VIRTUAL; ![ALL];
                         };
}

// #2393 — per-user favorited event sessions. Discriminator + loose sessionRef
// because TechEd (owned TechEdSessions, keyed by slug) and Devtoberfest
// (cross-container facade external.devtoberfest.Session, key ID String(36))
// have different identity schemes — same pattern as TaskRecords' taskType+taskLegacyId.
// Favorite = a row exists; unfavorite = row deleted (no soft-delete/status).
@assert.unique.favorite: [user, sourceType, sessionRef]
entity SessionFavorites : cuid, managed {
  user       : Association to Users @mandatory;
  sourceType : String @mandatory enum { TECHED; DEVTOBERFEST; };
  sessionRef : String(200) @mandatory;
}

entity DeveloperEnvironmentTabs : cuid, LegacyKeyed {
  user                      : Association to Users;
  tabName                   : String(255);
  tabOrder                  : Integer;
  links                     : Composition of many DeveloperEnvironmentLinks on links.tab = $self;
}

entity DeveloperEnvironmentLinks : cuid, LegacyKeyed {
  tab                       : Association to DeveloperEnvironmentTabs;
  title                     : String(255);
  url                       : String(1000);
  linkOrder                 : Integer;
}

entity Events : cuid, managed, LegacyKeyed {
  name                      : String(255);
  description               : LargeString;   // Shown on the app-space hero (#2133)
  startDate                 : Timestamp;
  endDate                   : Timestamp;
  timeZone                  : String(50);
  location                  : String(255);   // #2370 — free-form venue/city; homepage tile location
  eventUrl                  : String(1000);  // #2370 — clickthrough target for the Upcoming Events tile
  attendanceMode            : AttendanceMode @assert.range;  // #2370 — VIRTUAL | IN_PERSON | HYBRID
  eventType                 : EventType default 'OTHER' @assert.range;
  mission                   : Association to Missions;
  taskRecords               : Association to many TaskRecords on taskRecords.event = $self;
  prizes                    : Association to many Prizes on prizes.event = $self;
  // Event logo lockup (#2133). hasLogo/logoUpdatedAt mirror DevtoberfestConfig's
  // hasBanner/bannerUpdatedAt so serving handlers can 404 fast without a BLOB read.
  hasLogo                   : Boolean default false;
  logoUpdatedAt             : Timestamp;
  logo                      : Composition of one EventLogo on logo.event = $self;
}

// Per-event logo lockup image (#2133). 1:1 composition: the association IS the
// key, so exactly one logo row exists per event. Mirrors DevtoberfestBanner
// (db/devtoberfest.cds). Bytes are a single WebP rendition produced by the
// sharp pipeline in srv/lib/event-logo-store.js. Served publicly (anonymous)
// via GET /api/event-logo?eventLegacyId=N for the event-display + app-space pages.
entity EventLogo {
  key event     : Association to Events not null;
  image         : LargeBinary @Core.MediaType: mimeType;
  mimeType      : String(40)  @Core.IsMediaType default 'image/webp';
  sizeBytes     : Integer;
  sha256        : String(64);
  width         : Integer;
  height        : Integer;
  uploadedAt    : Timestamp;
}

entity Prizes : cuid, LegacyKeyed {
  name                      : String(255);
  event                     : Association to Events;
}

entity PrizeRecords : cuid, LegacyKeyed {
  user                      : Association to Users;
  event                     : Association to Events;
  prize                     : Association to Prizes;
  completionPathItem        : Association to CompletionPathItems;
  status                    : String(50);
}

entity Tags : cuid, LegacyKeyed {
  name                      : String(255);
  label                     : String(255);
  titlePath                 : String(255);
  virtual mdFormat           : String;
  semaphoreId               : String(255);                // NEW (PR-1 of #385): matches IMS_TAG.semaphore_id; nullable until PR-2 backfills
  isActualTag               : Boolean default false;      // NEW: matches IMS_TAG.is_actual_tag
  isInterestItem            : Boolean default false;      // NEW: matches IMS_TAG.is_interest_item
}

// Master taxonomy for the /browse/ Categories facet (#201). Seeded once
// via db/data/com.sap.developers.ims-Categories.csv; v1 admins edit only
// label/sortOrder/seedDescription. Add/remove categories is a v2 follow-up.
entity Categories : cuid, managed {
  slug             : String(64) @mandatory;
  label            : String(255) @mandatory;
  sortOrder        : Integer default 100;
  seedDescription  : LargeString;  // editable; tunes classifier accuracy
}

entity MissionCategories : cuid {
  mission   : Association to Missions;
  category  : Association to Categories;
  score     : Decimal(5, 4) default 1.0;  // cosine score; manual writes = 1.0
}

entity GroupCategories : cuid {
  group     : Association to Groups;
  category  : Association to Categories;
  score     : Decimal(5, 4) default 1.0;
}

entity TutorialCategories : cuid {
  tutorial  : Association to Tutorials;
  category  : Association to Categories;
  score     : Decimal(5, 4) default 1.0;
}

entity TutorialTags {
  key tutorial              : Association to Tutorials;
  key tag                   : Association to Tags;
}

entity GroupTags : cuid {
  group                     : Association to Groups;
  tag                       : Association to Tags;
}

entity MissionTags : cuid {
  mission                   : Association to Missions;
  tag                       : Association to Tags;
}

entity Accomplishments : cuid, LegacyKeyed {
  name                      : String(255);
  rule                      : String(2000);
  description               : String(1000);
}

entity AccomplishmentRecords : cuid, LegacyKeyed {
  user                      : Association to Users;
  accomplishment            : Association to Accomplishments;
  awardedAt                 : Timestamp;
}

@assert.unique.slug : [slug]
entity CompletionPaths : cuid, LegacyKeyed {
  mission                   : Association to Missions;
  name                      : String(255);
  description               : String(1000);
  slug                      : String(255);
  pathOrder                 : Integer;
  items                     : Composition of many CompletionPathItems on items.path = $self;
}

entity CompletionPathItems : cuid, LegacyKeyed {
  path                      : Association to CompletionPaths;
  taskLegacyId              : Integer;
  taskType                  : TaskType @assert.range;
  tutorial                  : Association to Tutorials;
  group                     : Association to Groups;
  checkpointTitle           : String(255);
  prize                     : Association to Prizes;
  itemOrder                 : Integer;
  // Issue #172 — branching paths. Items in the same path with the same
  // (altGroupKey, itemOrder) form one alt-group; null on linear backbone items.
  altGroupKey               : String(40);
  altGroupLabel             : String(120);
  altCondition              : String(500);
  // Issue #2864 — path-item level temporarily-unavailable flag
  temporarilyUnavailable    : Boolean default false;
  unavailableReason         : String(500);
}

entity GroupPathItems : cuid, LegacyKeyed {
  group                     : Association to Groups;
  tutorial                  : Association to Tutorials @mandatory;
  itemOrder                 : Integer;
  // Issue #172 — branching paths inside a Group's tutorial list.
  altGroupKey               : String(40);
  altGroupLabel             : String(120);
  altCondition              : String(500);
}

@assert.unique.tutorial : [tutorial]
entity TutorialMeta : cuid, managed, LegacyKeyed {
  tutorial                  : Association to Tutorials;
  reviewedDate              : Timestamp;
  owner                     : String(255);
  ownerEmail                : String(255);
  monitoredStatus           : String(50);
  notificationNumber        : Integer default 0;
  lastNotificationDate      : Timestamp;
  firstNotificationDate       : Timestamp;
  repository                  : Association to TutorialRepositories;
}

// #923 — Sage's "My Tutorials" panel is a personal watch list, not an
// authorship signal. In legacy Java IMS this is the
// IMS_DASHBOARD_MONITOR_RECORD table (see the Java model at
// D:/projects/com.sap.developers.ims/application/src/main/java/com/sap/
// developers/ims/model/DashboardMonitoredRecord.java). A user toggles
// "watch this tutorial" via a UI eye icon (setMonitoredStatus endpoint);
// the panel query filters TutorialMeta by rows joined to this table
// where userId == currentUser. The signal is completely orthogonal to
// TutorialMeta.owner/ownerEmail — those describe who's responsible for
// authoring/maintaining the tutorial (surfaced on the admin dashboard).
//
// The unique constraint prevents duplicate (user, tutorial) pairs — same
// invariant Java IMS enforces via @EqualsAndHashCode on
// DashboardMonitoredRecord.
@assert.unique.userTutorial : [user, tutorial]
entity TutorialMonitors : cuid, managed {
  user     : Association to Users;
  tutorial : Association to Tutorials;
}

entity TutorialContributors : cuid, LegacyKeyed {
  tutorial                  : Association to Tutorials;
  name                      : String(255);
  email                     : String(255);
  role                      : String(50);
  login                     : String(255);   // GitHub handle
  avatarUrl                 : String(1024);  // https://github.com/<login>.png
  profileUrl                : String(1024);  // https://github.com/<login>
  user                      : Association to Users;
}

// [#2811] Per-tutorial variable declarations — persisted from parsed frontmatter
// at publish time. Read-only in the Admin UI; written via replaceVariablesForSlug.
// HANA reserved-word safe: avoids name/type/required/key/value/default/order.
entity TutorialVariables : cuid, LegacyKeyed {
  tutorial                  : Association to Tutorials;
  varName                   : String(100);    // frontmatter `name`
  varLabel                  : String(255);    // frontmatter `label`
  varType                   : String(20);     // frontmatter `type` (string|number)
  maxLength                 : Integer;        // frontmatter `maxLength`
  isRequired                : Boolean;        // frontmatter `required`
  placeholder               : String(255);    // frontmatter `placeholder`
  defaultFrom               : String(50);     // frontmatter `default.from`
  defaultPattern            : String(500);    // frontmatter `default.pattern`
  configJson                : LargeString;    // full JSON.stringify of the variable object
  sortOrder                 : Integer;        // 0-based index in the declared array
}

@assert.unique.name : [name]
entity TutorialRepositories : cuid, LegacyKeyed {
  name                      : String(255);                          // matches IMS_TUTORIAL_REPOSITORY.repository_name
  repositoryOwner           : Association to TutorialContributors;  // matches IMS_TUTORIAL_REPOSITORY.repository_owner_id
}

entity ActiveLearnerRecords : cuid, LegacyKeyed {
  recordDate                : Date;
  count                     : Integer;
}

entity DashboardMonitoredRecords : cuid, LegacyKeyed {
  event                     : Association to Events;
  metric                    : String(255);
  value                     : Integer;
  recordedAt                : Timestamp;
}

entity StepFailures : cuid, LegacyKeyed {
  taskRecord                : Association to TaskRecords;
  stepNumber                : Integer;
  failureDate               : Timestamp;
  errorMessage              : String(2000);
}

entity NGDSFailedMessages : cuid, LegacyKeyed {
  payload                   : LargeString;
  errorMessage              : String(2000);
  createdAt                 : Timestamp;
  retryCount                : Integer default 0;
  maxRetries                : Integer default 10;
  status                    : String(30) enum { PENDING; RETRYING; FAILED; SUCCESS; };
}

entity ImsConfig : cuid, LegacyKeyed {
  ![key]                    : String(255);
  value                     : String(2000);
}

@cds.autoexpose @readonly
entity TimeZones {
  key code      : String(50);
  name          : String(100);
  utcOffset     : String(10);
}

entity JobLocks {
  key jobName               : String(100);
  lockedBy                  : String(255);
  lockedAt                  : Timestamp;
  expiresAt                 : Timestamp;
}

// Phase 4.5 (#746): per-job last-run health tracking. Sibling to JobLocks.
// Written by scheduler after each cron cycle (success or failure).
// Surfaced on admin UI tile as last-run-age per cron name.
// Spec: docs/superpowers/specs/2026-06-29-746-phase4.5-api-docs.md §4.6
entity JobLastRun {
  key jobName       : String(100);
      lastSuccessAt : Timestamp;
      lastErrorAt   : Timestamp;
      lastErrorMessage : String(2000);
}

entity PrimaryAccounts : cuid, LegacyKeyed {
  uuid                      : String(36);
  status                    : String(50);
}

entity SecondaryAccounts : cuid, LegacyKeyed {
  uuid                      : String(36);
  primaryAccount            : Association to PrimaryAccounts;
  status                    : String(50);
  mergedAt                  : Timestamp;
}

// GDPR / DSR audit trail. Mirrors the IMS Java ims_privacy_protection_audit
// table (PrivacyProtectionAction + PrivacyProtectionActionType enum). Three
// action kinds:
//   SEARCH    — admin looked up a user's record (DSR access request)
//   DOWNLOAD  — admin exported a user's data (DSR data-portability request)
//   ANONYMIZE — admin anonymized a user (DSR erasure request)
//
// dsrRequestNumber and createdBy added 2026-06-22 to close the IMS-parity
// gap (was silently dropping the DSR# input from anonymizeByDsrRequest
// before the schema extension; createdBy was missing entirely).
entity PrivacyProtectionActions : cuid, LegacyKeyed {
  userUuid                  : String(36);
  actionType                : String(50) @assert.range enum {
    SEARCH;
    DOWNLOAD;
    ANONYMIZE;
  };
  requestedAt               : Timestamp;
  completedAt               : Timestamp;
  status                    : String(50);
  // GDPR DSR request reference (audit ticket / case number). Required by IMS
  // legacy for ANONYMIZE actions; CAP previously silently dropped it.
  dsrRequestNumber          : String(255);
  // Auditor identity. Auto-populated from req.user.id on UI-driven writes;
  // migrator overrides for historical IMS rows.
  createdBy                 : String(255);
}

entity FeaturedTasks : cuid, LegacyKeyed {
  taskLegacyId              : Integer;
  taskType                  : String(20) enum { TUTORIAL; MISSION; GROUP; };
  featuredOrder             : Integer;
}

entity Alerts : cuid, managed {
  title                     : String(200)                              @mandatory;
  body                      : String(2000);
  severity                  : String(20) @mandatory enum {
    Information; Success; Warning; Error;
  } default 'Information';
  audience                  : String(20) @mandatory enum { ![ALL]; AUTHENTICATED; ADMIN; }
                                  default 'ALL';
  startsAt                  : Timestamp                                @mandatory;
  endsAt                    : Timestamp;
  ctaLabel                  : String(60);
  ctaUrl                    : String(500);
  dismissible               : Boolean default true;
  active                    : Boolean default true;
}

entity FailedEmails : cuid {
  to                        : String(2000);
  cc                        : String(2000);
  subject                   : String(500);
  body                      : LargeString;
  errorMessage              : String(2000);
  createdAt                 : Timestamp;
  retryCount                : Integer default 0;
  maxRetries                : Integer default 3;
  status                    : String(20) enum { PENDING; SENT; FAILED; } default 'PENDING';
}

entity ContentFiles : shared.ContentFilesAspect {}

entity ContentManifest : shared.ContentManifestAspect {}

// Option B (slug-targeted-delta-rebuild): mutable current-content table +
// append-only history. Coexist with ContentFiles/ContentManifest during the
// flag-gated dual-write migration; ContentFiles is retired one release after cutover.
entity ContentCurrent : shared.ContentCurrentAspect {}

entity ContentHistory : shared.ContentHistoryAspect {}

// Plain-text projection of published Hugo HTML, indexed for full-text search.
// Replaced (not versioned) on every publish so search reflects current content.
@cds.autoexpose: false
entity TutorialBodyText : shared.TutorialBodyTextAspect {}

// Issue #172 PR 3 — branch/skip spec sidecar; see db/_content-shape.cds.
@cds.autoexpose: false
entity BranchSpecs : shared.BranchSpecsAspect {}

@cds.autoexpose: false
entity RepoCatalog : shared.RepoCatalogAspect {}

entity PipelineLog : cuid, managed {
  pipelineType    : String(20) enum { CONTENT_PUBLISH; HUGO_BUILD; MTA_DEPLOY; SCHEDULED_JOB; GITHUB_DISPATCH; };
  status          : String(10) enum { RUNNING; SUCCESS; FAILED; };
  startedAt       : Timestamp;
  finishedAt      : Timestamp;
  durationMs      : Integer;
  initiator       : String(255);
  summary         : String(2000);
  errorDetails    : LargeString;
  metadata        : LargeString;
  statusCriticality : Integer @Core.Computed;
  virtual cfLogsUrl : String @Core.Computed;
  items           : Composition of many PipelineLogItems on items.pipelineLog = $self;
  jobItems        : Composition of many JobLogItems     on jobItems.jobLog   = $self;
}

// Per-slug failures captured during a pipeline run. Lets admins drill from a
// PipelineLog row into the specific tutorials that had issues.
entity PipelineLogItems : cuid {
  pipelineLog : Association to PipelineLog;
  slug        : String(255);
  phase       : String(20) enum { CONTENT; METADATA; BODYTEXT; EMBEDDINGS; };
  severity    : String(10) enum { ERROR; WARN; };
  message     : String(2000);
  severityCriticality : Integer @Core.Computed;
}

// Per-record output captured during a scheduled-job run. Lets admins drill from
// a JobExecutionLog row into the individual records the job processed
// (accounts merged, embeddings updated, notifications sent, ...).
entity JobLogItems : cuid {
  jobLog    : Association to PipelineLog;
  itemKey   : String(255);
  itemKind  : String(30) enum {
    ACCOUNT_MERGE; TUTORIAL_EMBEDDING; NOTIFICATION; NGDS_RETRY; CONTENT_VERSION; OTHER;
  };
  status    : String(10) enum { SUCCESS; SKIPPED; WARN; ERROR; };
  message   : String(2000);
  statusCriticality : Integer @Core.Computed;
}

// Real-time content publishing monitor (#3447).
// Unified across QA (rebuild-content-qa.yml) and DEV/PROD (rebuild-content.yml)
// in tutorials-hana so Admin-UI (AuthorService / AdminService) and SAGE
// (AuthorSageService) share one live view of content rebuild jobs, percentage
// progress, QA/PROD readiness URLs, and per-phase/per-slug errors.
@assert.unique.githubRunId : [githubRunId]
entity ContentPublishRuns : cuid, managed {
  githubRunId     : String(64);
  githubRunNumber : Integer;
  githubRunUrl    : String(500);
  workflowName    : String(120);
  channel         : String(10) enum { qa; dev; prod; };
  mode            : String(25);
  triggerEvent    : String(40);
  triggerSource   : String(255);
  status          : String(15) enum { QUEUED; RUNNING; SUCCESS; PARTIAL; FAILED; CANCELLED; };
  progressPct     : Integer default 0;
  currentPhase    : String(60);
  phaseLabel      : String(200);
  slugs           : LargeString;
  slugCount       : Integer default 0;
  publishedCount  : Integer default 0;
  errorCount      : Integer default 0;
  sourceRepo      : String(200);
  sourceRef       : String(120);
  prNumber        : Integer;
  prUrl           : String(500);
  actor           : String(120);
  initiator       : String(255);
  manifestVersion : Integer;
  previewUrls     : LargeString;
  summary         : String(2000);
  errorSummary    : String(2000);
  startedAt       : Timestamp;
  finishedAt      : Timestamp;
  durationMs      : Integer;
  lastHeartbeatAt : Timestamp;
  logs            : Composition of many ContentPublishRunLogs on logs.run = $self;
}

entity ContentPublishRunLogs : cuid {
  run       : Association to ContentPublishRuns;
  seq       : Integer;
  timestamp : Timestamp;
  phase     : String(60);
  level     : String(10) enum { INFO; WARN; ERROR; };
  slug      : String(255);
  message   : String(2000);
  details   : LargeString;
}

entity ChatSettings : cuid, managed {
  enabled              : Boolean default false;
  deploymentId         : String(100);
  modelName            : String(100);
  reasoningModelName   : String(100);
  batchModelName       : String(100);
  temperature          : Decimal(3, 2);
  maxTokens            : Integer;
  maxRequestsPerUser   : Integer default 100;
  bannerText           : String(500);

  // RAG / vector grounding (see docs/developers/architecture/joule.md "Tutorial Grounding")
  ragEnabled           : Boolean default false;
  embeddingModel       : String(100) default 'text-embedding-3-small';
  embeddingTopK        : Integer default 5;
  embeddingMinScore    : Decimal(4, 3) default 0.25;

  // Public anonymous semantic/vector search (#2246). When true, the
  // SearchService.semantic_search function + matching MCP tool (/mcp/search)
  // are live; when false they return 503. The agent sends TEXT only — the
  // server embeds server-side and returns scored content references (never
  // vectors, never accepts caller-supplied vectors). Reuses embeddingModel /
  // embeddingTopK / embeddingMinScore above for its defaults. Default OFF
  // (dev-only) until the corpora are backfilled and the anon surface is vetted.
  semanticSearchEnabled : Boolean default false;

  // AI code-check spike (issue #171). When false, /api/codecheck → 503
  // and the checkCode tool is omitted from toolsForContext().
  codeCheckEnabled     : Boolean default false;

  // AI free-text grader (issue #209). When false, /api/validate-answer → 503
  // and the dispatch short-circuits without calling the LLM.
  validateAnswerEnabled : Boolean default false;

  // Tutorial-level AI grading context (issue #3090). When true, the grading
  // subsystem uses context from TutorialGradingContext to enhance LLM-based
  // grading for AI-evaluated quiz questions and challenges.
  gradingContextEnabled : Boolean default false;

  // Branching paths runtime master flag (issue #172). When false:
  //   - /api/branches/decide → 404
  //   - /build/mission/<slug> omits `recommendation`
  //   - getBranchRecommendation chat tool not registered
  //   - Renderers degrade to "show all branches, no recommendation"
  branchingEnabled     : Boolean default false;

  // Knowledge Graph pathBetween tool for Phase 2 learning paths (#445).
  // When false, findLearningPath tool is not registered.
  kgPathBetweenEnabled : Boolean default false;

  // Knowledge Graph search expansion tool for tutorial navigator Joule handoff (#943).
  // When true, expandSearchConcepts tool is registered in the chat orchestrator's
  // standard path — LLM embeds the query, does cosine over Concepts.embedding,
  // takes one hop along ConceptEdges, joins TutorialConceptLinks.
  // Defaults to true (unlike the AI-quota-heavy ragEnabled / codeCheckEnabled /
  // kgPathBetweenEnabled flags) because expansion is cheap: 1 embed + 1 cosine
  // scan + 1-hop walk. Toggle OFF if telemetry shows problems.
  kgSearchExpansionEnabled : Boolean default true;

  // Server-side KG-boosted search ranking (#945). When true:
  //   - /search/SearchableItems rank formula extends to `fuzzy + 2.0 * kg_score`
  //     via SearchService.before('READ'); byte-identical to today when the KG
  //     signal is empty (empty query, KG off, timeout, zero ACTIVE concepts).
  //   - searchTutorials Joule tool annotates each hit with a `rationale`
  //     from the same shared cache — one signal, one cache, one flag.
  // Same cheap cost profile as kgSearchExpansionEnabled (1 embed + 1 cosine
  // scan + 1-hop walk, per query, cached 5 min in-process).
  searchKgRerankEnabled    : Boolean default true;

  // Knowledge Graph external-content recommendation tool (#1125). When true,
  // findRelatedContent is registered on the standard learner/admin path. Reuses
  // the same cached embed+cosine as kgSearchExpansionEnabled, then fans out over
  // the 8 external-content link tables (bounded by the <=5 concept set). Default
  // true (cheap, cache-reused); toggle off if telemetry shows problems.
  kgRelatedContentEnabled : Boolean default true;

  // Community-peers Joule tool (#1126). Default OFF — depends on the PROD
  // Louvain rollout + nightly labeling being live, so it ships dark and is
  // flipped on after PROD KgCommunity/KgCommunityLabel data is verified.
  communityPeersEnabled           : Boolean default false;

  // Puzzle hint Joule tool (this feature). Default OFF — the tool returns only
  // safe hint material (clue, length, correct crossing letters, wordplay type);
  // the answer never enters Joule's context. Flipped on by an Admin after review.
  puzzleHintEnabled               : Boolean default false;

  // Community-overlap SEARCH-RANK weight (#1171). The additive rank term
  // `+ W * (case when slug = '<peer>' then 1 else 0 end)` that boosts tutorials
  // sharing a Louvain community with the query's top concept-overlap hits.
  // Default 0 (OFF) → buildCommunityRankFragment short-circuits before any DB
  // work and the rank SQL stays byte-identical to the #945 KG_WEIGHT formula.
  // Only takes effect when searchKgRerankEnabled is also true (the community
  // term is computed inside the same before('READ') gate). Supersedes the
  // KG_COMMUNITY_WEIGHT env var, which is now only a fallback when this is null.
  // Enable deliberately after reviewing test/harness/community-rank-churn-report.md
  // — a value of 1.0–1.5 is defensible on the DEV corpus; broad queries whose
  // anchors land in the large Louvain cluster see heavy reordering.
  communityRankWeight             : Decimal(4, 2) default 0;

  // Daily LLM budget for kg-community-label-job (#1126). Mirrors the
  // newsRelevance… counter pattern so a first-run backlog of new community
  // fingerprints ramps over a few nights rather than spiking AI Core spend.
  communityLabelLlmBudgetPerDay   : Integer default 50;
  communityLabelLlmCallsToday     : Integer default 0;
  communityLabelLlmCallsCountedOn : Date;

  // #1034 SAP News developer-relevance filter.
  newsRelevanceLlmBudgetPerDay   : Integer default 100;
  newsRelevanceMargin            : Decimal(4, 3) default 0.150;
  newsFetchCadenceMinutes        : Integer default 60;
  newsRelevanceLlmCallsToday     : Integer default 0;
  newsRelevanceLlmCallsCountedOn : Date;

  // A2A (Agent-to-Agent) endpoint config (#1220 follow-up). Moved from env vars
  // to DB so admins tune them via /admin-ui/#joule without a restart. Nullable
  // URLs; a2aEnabled default true preserves the prior A2A_ENABLED!=='false' gate.
  a2aEnabled        : Boolean default true;
  a2aPublicBaseUrl  : String(500);
  a2aTokenUrl       : String(500);

  // Master on/off for operational alerting (SAP Alert Notification integration,
  // srv/lib/alerting.js). Admin-editable via /admin-ui/#joule; DB-backed (NOT an
  // env var) so ops can toggle live without a restart. Default false = dark.
  alertsEnabled     : Boolean default false;

  // What's New Joule tool (#1859). When true, the getWhatsNew tool is registered
  // on the learner path and the WHATS_NEW_GUIDANCE prompt layer is injected, so
  // Joule answers "what's new on the platform?" from the baked whats_new.json
  // digest instead of the tutorials-only refusal. Default true (unlike the
  // AI-quota-heavy flags) because the tool is cheap: it reads a build-time JSON
  // snapshot, with no AI Core call and no DB read. Admin kill-switch via
  // /admin-ui/#joule.
  whatsNewEnabled   : Boolean default true;

  // Joule Memory (#3476) — individual developer profile memory.
  // Ships dark (default false); enable in /admin-ui/#joule on DEV first.
  memoryEnabled                : Boolean default false;
  memoryImplicitCaptureEnabled : Boolean default true;
  maxMemoriesPerUser           : Integer default 100 @assert.range: [10, 250];
  memoryTokenBudget            : Integer default 800 @assert.range: [200, 2000];
}

// Phase 2-A foundation (#463). Mirrors the ChatSettings singleton pattern.
// Resolver at srv/lib/runtime-config/kg-settings.js layers DB > env > default.
// CSV seed at db/data/...-KnowledgeGraphSettings.csv MUST stay empty so HDI
// redeploy doesn't clobber operator-set values (see feedback_cap_csv_seeds_clobber_admin_data).
//
// All 4 columns are nullable on purpose. Null means "fall through to env"
// in the resolver. With a fresh deploy + no row + KNOWLEDGE_GRAPH_ENABLED=true
// in mtaext, behavior is identical to today. After an admin saves the row,
// DB values win.
entity KnowledgeGraphSettings : cuid, managed {
  enabled                    : Boolean;
  extractBuildCap            : Integer       @assert.range: [0, 100000];
  mergeSimThreshold          : Decimal(3, 2) @assert.range: [0.01, 1.00];
  mergeSimThresholdExtract   : Decimal(3, 2) @assert.range: [0.01, 1.00];
  onDemandExtractionEnabled  : Boolean default false;
  learningPathEnabled        : Boolean default false;  // learning-path reasoner, DEV-only
  conceptDefinitionsEnabled  : Boolean default false;  // #2426 LLM concept-definition generator, DEV-first
}

entity TutorialEmbedding {
  key tutorial_ID  : UUID;
  key stepNumber   : Integer;
  contentHash      : String(64);
  embeddingModel   : String(100);
  embedding        : Vector(1536);
  stepText         : LargeString;
  charCount        : Integer;
  createdAt        : Timestamp @cds.on.insert: $now;
}

entity TutorialFeedback : managed {
  key ID            : UUID;
  tutorialSlug      : String(200) @mandatory;
  submittedAt       : Timestamp default $now;
  wasAuthenticated  : Boolean default false;
  submitterIpHash   : String(64);
  ratingUseCase     : Integer @assert.range: [0, 10];
  ratingRelevance   : Integer @assert.range: [0, 10];
  ratingDuration    : Integer @assert.range: [0, 10];
  ratingStructure   : Integer @assert.range: [0, 10];
  ratingInteresting : Integer @assert.range: [0, 10];
  ratingVisuals     : Integer @assert.range: [0, 10];
  npsScore          : Integer @assert.range: [0, 10];
  comment           : String(2000);
  isIrrelevant      : Boolean default false;
  irrelevantReason  : String(500);
  relay             : Association to one TutorialFeedbackRelay on relay.feedback = $self;
}

// #3149 Phase 2 — Privacy-preserving blind author reply relay.
// Keeps the learner's Users FK in a dedicated table that is NEVER exposed on
// AuthorService/AdminService/AnalyticsService projections. Projections only
// surface replyEligible + the author's reply metadata; GDPR erasure deletes
// this row while leaving the anonymous TutorialFeedback rating/comment intact.
entity TutorialFeedbackRelay : managed {
  key feedback      : Association to TutorialFeedback;
  user              : Association to Users;
  allowAuthorReply  : Boolean default false;
  replyEligible     : Boolean default false;
  authorReply       : String(2000);
  repliedAt         : Timestamp;
  repliedBy         : String(255);
}

// #3149 Phase 3 — Canonical SAP Community discussion thread links for tutorials,
// missions, and groups. Keyed by (targetKind, targetSlug) so any learning object
// can link directly to a dedicated Khoros thread on community.sap.com.
entity CommunityThreadLinks : managed {
  key targetKind         : String(20);
  key targetSlug         : String(200);
  communityThreadUrl     : String(500) @mandatory;
  title                  : String(255);
}

// Author-supplied code-check material per (tutorial, step). Server-only:
// the referenceSolution column NEVER reaches the client. Populated by
// the publish-content pipeline; read by srv/lib/code-check-tool.js.
entity CodeCheckSpecs : managed {
  key tutorial         : Association to Tutorials;
  key stepNumber       : Integer;
  goal                 : LargeString @mandatory;
  language             : String(40);
  hints                : LargeString;        // JSON-encoded string[]
  allowFileUpload      : Boolean default false; // author opt-in via ###AllowFileUpload: true or ###Files (#3367)
  files                : LargeString;        // JSON-encoded Array<{ path: string, required: boolean }> (#3367 Phase 2)
  referenceSolution    : LargeString;        // server-only
  hasReference         : Boolean default false;
}

// Author-supplied, machine-checkable step postconditions (issue #2245 item #2).
// Populated by the publish-content pipeline (carry-forward upsert); consumed
// by #3 (skill bundles) / #4 (self-healing). No secret columns — public == full.
// NOT journaled (absent from persistence.cds), exactly like CodeCheckSpecs:
// fully regenerable from rules.vr on the next publish.
entity AssertSpecs : managed {
  key tutorial     : Association to Tutorials;
  key stepNumber   : Integer;
  key assertIndex  : Integer;       // 0-based order within the step
  assertType       : String(8);     // 'cmd' | 'http' | 'file'
  run              : LargeString;   // cmd
  expectExit       : Integer;       // cmd
  httpMethod       : String(8);     // http
  httpPath         : LargeString;   // http
  expectStatus     : Integer;       // http
  filePath         : LargeString;   // file
  expectContains   : Boolean;       // file (false ⇒ exists check)
  matchRegex       : LargeString;   // shared, nullable
}

// Every learner submission. Drives offline grader-quality evaluation.
// 'verdict' allows 'error' as a server-side outcome value (the LLM JSON
// schema only emits 'pass' | 'partial' | 'fail').
@analytics.exposed: true
entity CodeCheckSubmissions : managed {
  key ID               : UUID;
  user                 : Association to Users;
  tutorialSlug         : String(200) @mandatory;
  stepNumber           : Integer @mandatory;
  submittedCode        : LargeString @mandatory;
  language             : String(40);
  verdict              : String(10);
  summary              : LargeString;
  suggestions          : LargeString;        // JSON-encoded string[]
  correctAspects       : LargeString;        // JSON-encoded string[]
  modelName            : String(80);
  promptTokens         : Integer;
  completionTokens     : Integer;
  latencyMs            : Integer;
  errorReason          : String(200);
}

// Author-supplied free-text-grader specs per (tutorial, step, questionId).
// Populated by the publish-content pipeline; read by srv/lib/validate-answer-tool.js.
// Server-only — `correctAnswer` lives ONLY here for AI-graded questions.
// The parser (Task 2) strips correctAnswer from the public Hugo frontmatter
// when aiGrading: true, so the LLM grader's reference answer never enters
// the <script id="tutorial-data"> JSON shipped to clients.
entity ValidateAnswerSpecs : managed {
  key tutorial      : Association to Tutorials;
  key stepNumber    : Integer;
  key questionId    : String(40);
  questionText      : LargeString @mandatory;
  correctAnswer     : LargeString @mandatory;
  ruleType          : String(40);          // e.g. 'exact-match', 'regex', 'regex-begins-with'
  aiGrading         : Boolean default false;
  // [#2345] Capped YouTube transcript excerpt for video-sourced quizzes,
  // supplied to the AI grader as judgment context. Server-only (like
  // correctAnswer) — never shipped to clients. Null for step-sourced quizzes.
  videoContext      : LargeString;
}

// Author-supplied free-text reference answers for challenge-widget freeText
// nodes, per (tutorial, step, nodeId). Populated by the publish-content
// pipeline from the <slug>.challenge-answers.json sidecar; read by
// srv/lib/challenge-grade-tool.js at runtime. Server-only — `reference` lives
// ONLY here (anti-leak): ai-challenge-spec.js strips it from the public spec
// so the grader's reference answer never enters the tutorial-data JSON shipped
// to clients. MCQ answerIndex is public (client-graded) and NOT stored here.
// Mirrors ValidateAnswerSpecs (the AI-quiz path this subsystem clones). [#2441]
entity ChallengeAnswers : managed {
  key tutorial   : Association to Tutorials;
  key stepNumber : Integer;
  key nodeId     : String(40);
  prompt         : LargeString;
  reference      : LargeString @mandatory;
}

// Tutorial-level AI grading context (issue #3090). Provides semantic/background
// information for a tutorial to enhance LLM-based grading. Server-only — context
// is never shipped to clients and is read by the grading subsystem at request time.
// One row per tutorial.
entity TutorialGradingContext : managed {
  key tutorial : Association to Tutorials;
  context      : LargeString;
}

// Full parsed rules.vr rule set for a tutorial, persisted at publish time.
// Unlike ValidateAnswerSpecs (AI-graded only), this holds ALL rule types so
// the admin Validation Questions facet can display the complete rule set.
// options and correctAnswer are JSON-serialised; null when not applicable.
entity TutorialValidationRules {
  key tutorial     : Association to Tutorials;
  key stepNumber   : Integer;
  key questionId   : String(100);
      questionText : String(2000);
      ruleType     : String(50);   // single-choice | multiple-choice | regex | exact-match | ...
      questionType : String(20);   // MCQ | TEXT
      choiceMode   : String(20);   // single | multiple | null
      options      : LargeString;  // JSON array of option strings (MCQ) or null
      correctAnswer: LargeString;  // reference answer (client-graded) or null when aiGrading
      aiGrading    : Boolean default false;
}

// [#3420] Staging store for single-repo rules.vr secret answers pushed from a
// PR branch before a brand-new tutorial slug has its `Tutorials` row created
// by `/content/publish`. Keyed by canonical lowercase `slug`. Promoted into
// TutorialValidationRules / ValidateAnswerSpecs / CodeCheckSpecs /
// TutorialGradingContext (and deleted from here) on first publish. Protected
// by CONTENT_API_KEY Bearer auth; never exposed on OData services.
entity StagedRulesVrAnswers : managed {
  key slug         : String(200);
  key artifactKind : String(30);   // 'VALIDATION_RULE' | 'VALIDATE_ANSWER_SPEC' | 'CODECHECK_SPEC' | 'GRADING_CONTEXT'
  key itemKey      : String(120);  // '<stepNumber>:<questionId>' | '<stepNumber>' | 'context'
      stepNumber   : Integer;
      payloadJson  : LargeString;
}

// Every learner submission. Drives offline grader-quality evaluation.
// 'verdict' allows 'error' as a server-side outcome value (the LLM JSON
// schema only emits 'pass' | 'partial' | 'fail').
@analytics.exposed: true
entity ValidateAnswerSubmissions : managed {
  key ID            : UUID;
  user              : Association to Users;
  tutorialSlug      : String(200) @mandatory;
  stepNumber        : Integer @mandatory;
  questionId        : String(40) @mandatory;
  questionText      : LargeString;         // captured for offline eval
  correctAnswer     : LargeString;         // captured for offline eval
  submittedAnswer   : LargeString @mandatory;
  verdict           : String(10);          // 'pass'|'partial'|'fail'|'error'
  summary           : LargeString;
  hint              : LargeString;         // null on pass/fail; populated on partial
  modelName         : String(80);
  promptVersion     : String(10);
  promptTokens      : Integer;
  completionTokens  : Integer;
  latencyMs         : Integer;
  errorReason       : String(200);
}

// Issue #173 — author-side AI assist requests (initially OS-variant generation
// for the VS Code authoring plugin, but the `feature` column makes it forward-
// compatible for future authoring-AI flows). v1 persists sourceMarkdown and
// variants verbatim — no PII concern since this is author-supplied content,
// not end-user input. Future eval harnesses consume these rows directly.
@analytics.exposed: true
entity AuthorAiRequests : managed {
  key ID            : UUID;
  authorId          : String(80);          // XSUAA user ID, plain (SAP-employee authors only)
  feature           : String(40) @mandatory;  // 'os-variants' (initial); future flows extend this
  sourceOS          : String(20);
  targetOSes        : String(80);          // comma-joined list, e.g. 'macOS,Linux'
  sourceMarkdown    : LargeString;
  variants          : LargeString;         // JSON-stringified array of {os, markdown}
  sourceLength      : Integer;
  variantsLength    : Integer;
  model             : String(80);
  tokensUsed        : Integer;
  durationMs        : Integer;
  errorCode         : String(200);         // null on success
  // PR-3 of spec 2026-06-24-tutorials-admin-tile-expansion-design.
  // Both FKs nullable + populated when the writer knows them. The
  // tutorial association lets the admin Tutorials OP filter
  // AuthorAiRequests for the currently-bound tutorial. The user
  // association mirrors the FK pattern established in PR #618
  // (Tutorials.author, TutorialContributors.user); the existing
  // authorId String stays as the XSUAA-claim source-of-truth and
  // can be backfilled into user_ID later by the same resolver path
  // used in srv/lib/resolve-tutorial-author.js.
  tutorial          : Association to Tutorials;
  user              : Association to Users;
}

/**
 * UIEvent — anonymous client-side telemetry for the / vs /browse/ A/B test (#204).
 *
 * Deliberately NOT @PersonalData: sessionId is per-tab anonymous (browser-generated
 * UUID v4 in sessionStorage, cleared on tab close). userAgent is truncated. No
 * userId, IP, or fingerprint. Stays outside the anonymization cascade. See
 * docs/superpowers/specs/2026-06-04-ab-instrumentation-design.md.
 */
entity UIEvent {
  key ID            : UUID;
      sessionId     : String(36) @mandatory;           // browser-generated UUID v4
      surface       : String(32) @mandatory;           // '/', '/browse/', '/tutorials/'
      eventType     : String(32) @mandatory;           // page_view | filter_change | card_click | pagination_change | rail_show_all_click | scroll_depth | page_leave | referred_view
      timestamp     : Timestamp @mandatory;            // browser-side (ms precision)
      receivedAt    : Timestamp default $now;          // server-side
      payload       : LargeString;                     // JSON-serialized type-specific fields
      userAgent     : String(512);                     // truncated to first 512 chars
      buildAt       : String(32);                      // hugo build hash for diff-attribution
}

// ── Issue #172: branching paths telemetry ───────────────────────────────────

type BranchSurface : String(20) enum {
  missionAltGroup;
  tutorialBranch;
  tutorialSkip;
}

type BranchReasonKind : String(20) enum {
  condition;
  ranker;
  default;
}

type BranchSource : String(20) enum {
  pageLoad;
  click;
  jouleTool;
}

@analytics.exposed
entity BranchDecisions : managed {
  key ID                 : UUID;
  user                   : Association to Users;        // null for anonymous
  surface                : BranchSurface;
  missionSlug            : String(255);
  tutorialSlug           : String(255);
  branchPointId          : String(120);
  recommendedKey         : String(40);
  chosenKey              : String(40);                  // null = recommendation log only
  recommendationKind     : BranchReasonKind;
  confidence             : Decimal(5, 4);               // 0..1
  source                 : BranchSource;
  followedRecommendation : Boolean;
}


// Phase 2-B (#464): Secrets-visibility metadata-only inventory.
// Tracks WHAT credentials exist, WHEN they expire, WHO owns rotation.
// Does NOT store secret values — those stay in CF env / mtaext / GH Actions
// secrets. Phase 2-C (#465) will add encryptedValue + encryptionKeyId
// columns once the encryption-key management decision is made.
//
// Daily cron (srv/jobs/secret-expiry-check.js, 04:11 UTC) computes
// days-remaining and surfaces warnings via /admin/secretWarnings() ↦
// admin-shell notifications popover.
//
// CSV seed at db/data/...-Secrets.csv MUST stay empty per the
// HDI-clobbers-admin-edits footgun ([feedback_cap_csv_seeds_clobber_admin_data]).
// Initial seeding is a one-shot script: scripts/seed-secrets.cjs.
//
// Note: @assert.unique uses the field-level form here because the
// entity-level array form `[![key]]` is ambiguous to the CDS parser
// (the closing `]` of `![key]` collides with the array's closing `]`).
// Field-level uniqueness gives the same constraint.
entity Secrets : cuid, managed {
  ![key]              : String(120) @assert.unique;
  description         : String(500);
  kind                : String(40);
  rotationOwner       : String(120);
  rotationDocsUrl     : String(500);
  expiresAt           : Date;
  lastRotatedAt       : Timestamp;
}


// Phase 3 (#466): UI events telemetry feature flag.
// Resolver at srv/lib/runtime-config/ui-events-settings.js layers DB > env > default.
// CSV seed must stay empty (HDI-clobbers-admin-edits footgun).
entity UiEventsSettings : cuid, managed {
  enabled              : Boolean;
}


// Phase 3 (#466): Search /search/* per-IP rate limit.
// rateLimitMax = requests-per-window; rateLimitWindowMs = rolling window in ms.
// Range upper bound on windowMs at 600000 (10min) prevents an admin from
// configuring a 1-hour rate-limit cell that would persist rejection state
// across deploys.
entity SearchSettings : cuid, managed {
  rateLimitMax         : Integer @assert.range: [0, 100000];
  rateLimitWindowMs    : Integer @assert.range: [1000, 600000];
}


// Phase 3 (#466): Navigator nested-group inclusion flag.
// When true, /build/navigator emits cards for nested groups (richer behavior,
// ~65 extra cards on dev). False matches developers.sap.com chip-counts.
// See issue #364.
entity NavigatorSettings : cuid, managed {
  includeNestedGroups  : Boolean;
}


// Phase 3 (#466): Display dashboard URL used in contributor-notification emails.
// Default fallback (when null) is the prod approuter URL.
entity DisplaySettings : cuid, managed {
  dashboardUrl         : String(500);
}


// Phase 3 (#466): Tenant-wide config bag.
// allowedCorsOrigins: comma-separated origin URLs (raw env-var format).
// rebuildTargetEnv: dev/qa/prod controlling rebuild-trigger workflow_dispatch
//   target. NOT @assert.range enum-constrained at the DB level — only the
//   admin-tile ComboBox enforces the value set. Direct OData PATCH (e.g. via
//   curl by an Admin) bypasses validation. Deliberate: matches the
//   no-write-time-validation stance for the other special-shape Tenant fields.
//   Add @assert.range enum if this becomes painful (Phase 4).
// techUsers: legacy JSON-array format (raw env-var format).
// techUsersMapping: 'tech_id1:real_uuid1;tech_id2:real_uuid2' (raw env-var format).
//
// LargeString chosen for the 3 special-shape fields (CORS, techUsers,
// techUsersMapping) to avoid silent truncation if these grow beyond 2000
// chars in a multi-tenant rollout.
//
// Special-shape fields stored as raw String/LargeString — consumers keep their
// existing parse logic. No write-time validation in this PR (matches today's
// env-var typo failure mode); add @assert.format if validation becomes painful.
entity TenantSettings : cuid, managed {
  allowedCorsOrigins   : LargeString;
  rebuildTargetEnv     : String(10);
  techUsers            : LargeString;
  techUsersMapping     : LargeString;
}

// --- Observability (#805) ---------------------------------------------------
// Generic 5-min rollup. Composite primary key so both CF instances write
// the same window independently (no job-lock on the rollup writer).
// See docs/superpowers/specs/2026-07-02-805-observability-instrumentation-design.md
@cds.persistence.table
@analytics.exposed
entity MetricSnapshots : managed {
  key windowStart  : Timestamp;     // aligned to 5-min boundary
  key metric       : String(64);    // e.g. 'content.cache.hit'
  key instanceId   : String(64);    // process.env.CF_INSTANCE_GUID || `local-${pid}`
  kind         : String(16);        // 'counter' | 'histogram' | 'gauge'
  count        : Integer64;
  value        : Double;            // counters/gauges: sum or current
  p50          : Double;            // histograms only
  p95          : Double;
  p99          : Double;
  max          : Double;
  tags         : String(255);       // reserved for future dimensions (JSON)
}

// Per-publish detail row. `cuid` for UUID key; @assert.unique.session
// prevents duplicate rows from failed-retry.
@cds.persistence.table
@analytics.exposed
@assert.unique.session : [sessionId]
entity PublishTimings : cuid, managed {
  sessionId       : String(36);     // = ContentManifest.sessionId = PipelineLog.ID
  manifestVersion : Integer;
  mode            : String(16);     // 'delta' | 'full' | 'heal'
  initiator       : String(255);
  slugCount       : Integer;
  beginMs         : Integer;        // createdAt → firstAppendAt
  appendMsTotal   : Integer;        // sum of append handler wall-clocks
  commitMs        : Integer;        // commit handler wall-clock
  totalMs         : Integer;        // createdAt → commit response sent
  outcome         : String(16);     // 'committed' | 'aborted' | 'rejected'
}

// #3664 — Per-user persistent ABAP Cloud Playground workspace (shared across
// VS Code ADT and /abap-playground/). Scalar metadata columns sit alongside the
// gzipped AFF bundle BLOB so /me/ stats, Admin metrics, and nightly cleanup
// queries never touch HANA LOB locators.
@assert.unique.userUnique : [user]
entity AbapPlaygroundWorkspaces : cuid, managed {
  user                : Association to Users @mandatory;
  revision            : Integer not null default 1;
  starterId           : String(64) default 'default';
  activeFile          : String(128) default 'zcl_demo_hello.clas.abap';
  fileCount           : Integer not null default 0;
  rawBytes            : Integer not null default 0;
  compressedBytes     : Integer not null default 0;
  objectSummaryJson   : LargeString;
  lastClient          : String(32) default 'web-ide';
  isCustomized        : Boolean not null default false;
  lastAccessedAt      : Timestamp;
  expiresAt           : Timestamp;
  expiryWarningSentAt : Timestamp;
  flushesToday        : Integer not null default 0;
  flushDay            : Date;
  bundleGzip          : LargeBinary;
}
