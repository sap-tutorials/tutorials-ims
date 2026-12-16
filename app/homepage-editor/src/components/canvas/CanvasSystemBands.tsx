import { createElement } from 'react';
import {
  CARD_BADGES,
  DEFAULT_VERB_DEFS,
  isSafeHref,
  type CommunityLaneSection,
  type DirectoryFooterSection,
  type EventsBandSection,
  type FeaturedTopicsCarouselSection,
  type ForYouRowSection,
  type TopicClustersBandSection,
  type VerbExtraSection,
  type VerbSpineSection,
  type VideoBandSection,
} from '@tutorials/homepage-layout';
import { buildSectionEnvelopeProps, type CanvasRenderContext } from './types';

const CARD_BADGE_SET = new Set<string>(CARD_BADGES);

function sortOrderValue(value: unknown): number {
  return typeof value === 'number' && !Number.isNaN(value) ? value : 100;
}

function Ui5Icon({ name }: { name: string }) {
  return createElement('ui5-icon', { name });
}

function LoginLockInline() {
  return (
    <span
      className="hp-login-lock"
      role="img"
      aria-label="Sign-in required"
      title="Sign-in required"
    >
      <svg
        width="11"
        height="11"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <rect x="5" y="10.5" width="14" height="10" rx="2" fill="currentColor" />
        <path
          d="M8 10.5V8a4 4 0 0 1 8 0v2.5"
          stroke="currentColor"
          strokeWidth="2"
          fill="none"
        />
      </svg>
    </span>
  );
}

const VERB_HREF_MAP = Object.fromEntries(DEFAULT_VERB_DEFS.map((v) => [v.verbKey, v.href]));

export function CanvasVerbSpine({
  section,
  ctx,
}: {
  section: VerbSpineSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const customDefs = ctx.renderOptions?.verbDefinitions;
  const verbDefs =
    Array.isArray(customDefs) && customDefs.length > 0
      ? [...customDefs].sort((a, b) => sortOrderValue(a.sortOrder) - sortOrderValue(b.sortOrder))
      : DEFAULT_VERB_DEFS;
  const allRows = Array.isArray(ctx.renderOptions?.allShelfRows)
    ? ctx.renderOptions.allShelfRows
    : [];

  return (
    <nav
      className="verb-spine"
      {...envProps}
      data-personalize="verb-order"
      data-skeleton="verb-spine"
      aria-label="Developer paths"
    >
      <ul className="hp-verbs">
        {verbDefs.map((v) => {
          const vKey = String(v.verbKey || '').toUpperCase();
          const vLabel = String(v.label || vKey);
          const vIcon = String(v.iconName || 'navigation-right-arrow');
          const rawHref = typeof v.href === 'string' && isSafeHref(v.href) ? v.href : null;
          const vHref = rawHref || VERB_HREF_MAP[vKey] || '/';
          const tagline = typeof v.tagline === 'string' ? v.tagline : '';
          const whyItMatters = typeof v.whyItMatters === 'string' ? v.whyItMatters : '';

          const startHere = allRows
            .filter(
              (r) =>
                r &&
                r.verb === vKey &&
                r.shelf === 'START_HERE' &&
                r.linkStatus !== 'BROKEN' &&
                r.isActive !== false,
            )
            .sort((a, b) => sortOrderValue(a.sortOrder) - sortOrderValue(b.sortOrder))
            .slice(0, 3);
          const previewTitles = startHere.map((r) => String(r.title || '')).filter(Boolean);

          return (
            <li key={vKey} data-verb={vKey.toLowerCase()}>
              <div
                data-island="verb-flip-tile"
                data-verb-key={vKey}
                data-label={vLabel}
                data-icon-name={vIcon}
                data-tagline={tagline}
                data-why-it-matters={whyItMatters}
                data-href={vHref}
                data-preview={JSON.stringify(previewTitles)}
                className="hp-verb-island"
              >
                <a href={vHref} className="hp-verb">
                  <div className="hp-verb__icon" aria-hidden="true">
                    <Ui5Icon name={vIcon} />
                  </div>
                  <div className="hp-verb__label">{vLabel}</div>
                  {previewTitles.length > 0 && (
                    <ul className="hp-verb__preview" aria-label={`${vLabel} highlights`}>
                      {previewTitles.map((title, idx) => (
                        <li key={idx}>{title}</li>
                      ))}
                    </ul>
                  )}
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function CanvasForYouRow({
  section,
  ctx,
}: {
  section: ForYouRowSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const heading = section.heading || 'Recommended for you';
  const titleId = `for-you-heading-${section.id}`;

  return (
    <section
      className="hp-band for-you-row"
      {...envProps}
      data-personalize="for-you"
      hidden={!ctx.interactive && !ctx.renderOptions?.includeHidden}
      aria-labelledby={titleId}
    >
      <div className="for-you-row__header">
        <h2 id={titleId} className="hp-band__title">
          {heading}
        </h2>
        <span className="for-you-row__because" data-for-you-because="" />
      </div>
      {ctx.interactive && (
        <p className="hp-system-band-hint">
          Personalized row — hydrated for signed-in visitors by homepage-personalizer.
        </p>
      )}
    </section>
  );
}

export function CanvasEventsBand({
  section,
  ctx,
}: {
  section: EventsBandSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const heading = section.heading || 'Upcoming events';
  const viewAllHref =
    section.viewAllHref && isSafeHref(section.viewAllHref) ? section.viewAllHref : null;

  return (
    <section
      className="hp-band homepage-events-band"
      {...envProps}
      data-app="homepage-events-band"
      aria-label={heading}
    >
      <div className="hp-shelf__header">
        <h2 className="hp-band__title">{heading}</h2>
        {viewAllHref && (
          <a className="hp-shelf__view-all" href={viewAllHref}>
            {'View all \u2192'}
          </a>
        )}
      </div>
      <div className="events-band__chips events-band__chips--skeleton" aria-hidden="true">
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} className="events-band__chip events-band__chip--skeleton" />
        ))}
      </div>
      <div className="events-band__cards events-band__cards--skeleton" aria-hidden="true">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="event-card event-card--skeleton" />
        ))}
      </div>
    </section>
  );
}

export function CanvasVideoBand({
  section,
  ctx,
}: {
  section: VideoBandSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const heading = section.heading || 'Latest videos';
  const titleId = `hp-videos-title-${section.id}`;
  const viewAllHref =
    section.viewAllHref && isSafeHref(section.viewAllHref) ? section.viewAllHref : null;

  return (
    <section id="hp-videos" className="hp-band" {...envProps} aria-labelledby={titleId}>
      <div className="hp-shelf__header">
        <h2 id={titleId} className="hp-band__title">
          {heading}
        </h2>
        {viewAllHref && (
          <a className="hp-shelf__view-all" href={viewAllHref}>
            {'View all \u2192'}
          </a>
        )}
      </div>
      <div data-island="videos">
        {ctx.interactive && (
          <p className="hp-system-band-hint">
            SAP Developer News &amp; YouTube videos — hydrated by homepage-bands island.
          </p>
        )}
      </div>
    </section>
  );
}

export function CanvasFeaturedTopicsCarousel({
  section,
  ctx,
}: {
  section: FeaturedTopicsCarouselSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const heading = section.heading || 'Featured missions';
  const titleId = `hp-featured-title-${section.id}`;
  const etag =
    typeof ctx.renderOptions?.featuredTopics?.etag === 'string'
      ? ctx.renderOptions.featuredTopics.etag
      : '';
  const slides = Array.isArray(ctx.renderOptions?.featuredTopics?.snapshot)
    ? ctx.renderOptions.featuredTopics.snapshot
    : [];
  const pending = slides.length === 0 && !ctx.interactive && !ctx.renderOptions?.includeHidden;

  return (
    <section
      className={`hp-band hp-featured-carousel${pending ? ' hp-featured-carousel--pending' : ''}`}
      {...envProps}
      data-app="featured-topics-carousel"
      data-etag={etag}
      aria-roledescription="carousel"
      aria-label={heading}
    >
      <div className="hp-featured-carousel__header">
        <h2 id={titleId} className="hp-band__title">
          {heading}
        </h2>
        <a className="hp-featured-carousel__see-all" href="/tutorial-navigator/">
          {'Browse all \u2192'}
        </a>
      </div>
      <div className="hp-featured-carousel__viewport" aria-live="polite">
        {slides.length > 0
          ? slides.map((slide, idx) => {
              const missions = Array.isArray(slide.missions) ? slide.missions : [];
              return (
                <div
                  key={String(slide.conceptSlug || idx)}
                  className={`hp-featured-carousel__slide ${idx === 0 ? 'is-active' : 'hidden'}`}
                  id={`featured-${String(slide.conceptSlug || idx)}`}
                  role="group"
                  aria-roledescription="slide"
                  aria-label={`${String(slide.displayTitle || '')}, slide ${idx + 1} of ${slides.length}`}
                >
                  <h3 className="hp-featured-carousel__topic">
                    {String(slide.displayTitle || '')}
                  </h3>
                  <div className="hp-featured-carousel__grid cards">
                    {missions.map((m: Record<string, unknown>, mIdx: number) => {
                      const href =
                        typeof m.href === 'string' && isSafeHref(m.href) ? m.href : null;
                      const inner = (
                        <>
                          <strong className="hp-card__title">{String(m.title || '')}</strong>
                          {typeof m.description === 'string' && m.description && (
                            <p className="hp-card__summary">{m.description}</p>
                          )}
                        </>
                      );
                      return href ? (
                        <a key={mIdx} className="hp-card hp-card__link" href={href}>
                          {inner}
                        </a>
                      ) : (
                        <div key={mIdx} className="hp-card hp-card__link">
                          {inner}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          : ctx.interactive && (
              <p className="hp-system-band-hint">
                Featured topics carousel — hydrated by featured-topics-carousel island.
              </p>
            )}
      </div>
      <nav className="hp-featured-carousel__controls" aria-label="Carousel controls">
        <button type="button" data-action="prev" aria-label="Previous topic">
          <span aria-hidden="true">&#x2039;</span>
        </button>
        <button
          type="button"
          data-action="play-pause"
          aria-label="Pause auto-advance"
          aria-pressed="false"
        >
          <span aria-hidden="true">&#x23F8;</span>
        </button>
        <button type="button" data-action="next" aria-label="Next topic">
          <span aria-hidden="true">&#x203A;</span>
        </button>
        <ol className="hp-featured-carousel__dots" role="tablist">
          {slides.map((slide, idx) => (
            <li key={idx} role="presentation">
              <button
                type="button"
                role="tab"
                data-slide-index={idx}
                aria-selected={idx === 0 ? 'true' : 'false'}
                aria-label={`Show ${String(slide.displayTitle || '')}`}
              />
            </li>
          ))}
        </ol>
      </nav>
    </section>
  );
}

export function CanvasCommunityLane({
  section,
  ctx,
}: {
  section: CommunityLaneSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const heading = section.heading || 'Community';
  const titleId = `hp-community-title-${section.id}`;

  return (
    <section id="hp-community" className="hp-band" {...envProps} aria-labelledby={titleId}>
      <h2 id={titleId} className="hp-band__title">
        {heading}
      </h2>
      <div data-island="community">
        <div className="hp-community__cols">
          <div
            className="hp-community__col"
            data-community-col="advocates"
            aria-label="Developer advocates"
          >
            {ctx.interactive && <p className="hp-system-band-hint">Developer Advocates</p>}
          </div>
          <div
            className="hp-community__col"
            data-community-col="blogs"
            aria-label="Community blog posts"
          >
            {ctx.interactive && <p className="hp-system-band-hint">Community Blog Posts</p>}
          </div>
          <div
            className="hp-community__col"
            data-community-col="news"
            aria-label="Developer news"
          >
            {ctx.interactive && <p className="hp-system-band-hint">Developer News</p>}
          </div>
        </div>
      </div>
    </section>
  );
}

export function CanvasTopicClustersBand({
  section,
  ctx,
}: {
  section: TopicClustersBandSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const heading = section.heading || 'Explore topic clusters';
  const titleId = `hp-topic-clusters-title-${section.id}`;
  const etag =
    typeof ctx.renderOptions?.topicClusters?.etag === 'string'
      ? ctx.renderOptions.topicClusters.etag
      : '';
  const clusters = Array.isArray(ctx.renderOptions?.topicClusters?.clusters)
    ? ctx.renderOptions.topicClusters.clusters
    : [];

  return (
    <section
      className="hp-band hp-topic-clusters"
      {...envProps}
      data-app="topic-clusters-band"
      data-etag={etag}
      aria-labelledby={titleId}
    >
      <h2 id={titleId} className="hp-band__title">
        {heading}
      </h2>
      <a className="hp-topic-clusters__see-all" href="/topics/">
        {'See all topics \u2192'}
      </a>
      <div className="hp-topic-clusters__grid">
        {clusters.length > 0
          ? clusters.map((cluster, idx) => {
              const items = Array.isArray(cluster.items) ? cluster.items : [];
              const fp = String(cluster.communityFingerprint || idx);
              return (
                <div
                  key={fp}
                  className="hp-topic-clusters__cluster"
                  data-fp={fp}
                  id={`cluster-${fp}`}
                >
                  <h3 className="hp-topic-clusters__label">{String(cluster.label || '')}</h3>
                  {typeof cluster.rationale === 'string' && cluster.rationale && (
                    <p className="hp-topic-clusters__rationale">{cluster.rationale}</p>
                  )}
                  <ul className="hp-topic-clusters__links">
                    {items.map((item: Record<string, unknown>, iIdx: number) => {
                      const href =
                        typeof item.href === 'string' && isSafeHref(item.href) ? item.href : null;
                      const label = String(item.title || item.slug || '').trim();
                      if (!label || !href) return null;
                      const kind = String(item.kind || 'tutorial');
                      return (
                        <li key={iIdx} data-kind={kind} data-slug={String(item.slug || '')}>
                          <a href={href}>{label}</a>
                          <span className={`hp-tc-badge hp-tc-badge--${kind}`}>{kind}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })
          : ctx.interactive && (
              <p className="hp-system-band-hint">
                Knowledge Graph Louvain topic clusters — hydrated by topic-clusters-band island.
              </p>
            )}
      </div>
    </section>
  );
}

export function CanvasDirectoryFooter({
  section,
  ctx,
}: {
  section: DirectoryFooterSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const allRows = Array.isArray(ctx.renderOptions?.allShelfRows)
    ? ctx.renderOptions.allShelfRows
    : [];

  return (
    <footer className="hp-directory" {...envProps} aria-label="Site directory">
      {DEFAULT_VERB_DEFS.map((v) => {
        const verbRows = allRows
          .filter(
            (r) =>
              r && r.verb === v.verbKey && r.linkStatus !== 'BROKEN' && r.isActive !== false,
          )
          .sort((a, b) => sortOrderValue(a.sortOrder) - sortOrderValue(b.sortOrder));

        return (
          <div key={v.verbKey} className="hp-directory__col">
            <h3>{v.label}</h3>
            {verbRows.length > 0 && (
              <ul>
                {verbRows.map((row, idx) => {
                  const href =
                    typeof row.url === 'string' && isSafeHref(row.url) ? row.url : null;
                  if (!href) return null;
                  const isExternal =
                    row.isExternal !== undefined
                      ? Boolean(row.isExternal)
                      : href.startsWith('https://');
                  const requiresLogin = Boolean(row.requiresLogin);
                  const badge =
                    typeof row.badge === 'string' && CARD_BADGE_SET.has(row.badge)
                      ? row.badge
                      : undefined;
                  return (
                    <li
                      key={String(row.ID || idx)}
                      data-island="link-explainer-popover"
                      data-entry-id={String(row.ID || '')}
                      data-title={String(row.title || '')}
                      data-tagline={String(row.tagline || '')}
                      data-why-it-matters={String(row.whyItMatters || '')}
                      data-description={String(row.description || '')}
                      data-href={href}
                      data-is-external={isExternal ? 'true' : 'false'}
                      data-requires-login={requiresLogin ? 'true' : 'false'}
                      data-badge={badge}
                      className="hp-directory__item"
                    >
                      <a
                        href={href}
                        target={isExternal ? '_blank' : undefined}
                        rel={isExternal ? 'noopener' : undefined}
                      >
                        {String(row.title || '')}
                        {requiresLogin && (
                          <>
                            {' '}
                            <LoginLockInline />
                          </>
                        )}
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}

      <div className="hp-directory__utility">
        {section.showLoginLegend !== false && (
          <p className="hp-directory__legend">
            <LoginLockInline /> Sign-in required for marked destinations
          </p>
        )}
        <ul>
          <li>
            <a href="https://github.com/sap-tutorials" target="_blank" rel="noopener">
              GitHub
            </a>
          </li>
          <li>
            <a href="https://www.sap.com" target="_blank" rel="noopener">
              {'SAP corporate site \u2192'}
            </a>
          </li>
        </ul>
      </div>
    </footer>
  );
}

export function CanvasVerbExtraSection({
  section,
  ctx,
}: {
  section: VerbExtraSection;
  ctx: CanvasRenderContext;
}) {
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const extraKind = section.extraKind || 'curated-paths';

  if (extraKind === 'btp-service-catalog') {
    return (
      <section
        className="verb-extra verb-extra--btp-catalog"
        {...envProps}
        data-extra-kind="btp-service-catalog"
      >
        <h2>{section.heading || 'SAP Business AI Platform service catalog'}</h2>
        <p>
          {section.subtitle ||
            'Browse every service available on SAP Business AI Platform with pricing, regions, and guided missions.'}
        </p>
        <a
          className="verb-extra__cta"
          href="https://discovery-center.cloud.sap"
          target="_blank"
          rel="noopener"
        >
          {'Open Discovery Center \u2192'}
        </a>
      </section>
    );
  }

  if (extraKind === 'events-calendar') {
    return (
      <section
        className="verb-extra verb-extra--events"
        {...envProps}
        data-extra-kind="events-calendar"
      >
        <h2>{section.heading || 'Events calendar'}</h2>
        <p>
          {section.subtitle || 'Conferences, CodeJams, Devtoberfest, and community meetups.'}
        </p>
        <div data-island="events" data-mode="full-calendar">
          {ctx.interactive && (
            <p className="hp-system-band-hint">
              Full events calendar — hydrated by homepage-events-band island.
            </p>
          )}
        </div>
      </section>
    );
  }

  const paths = Array.isArray(ctx.renderOptions?.curatedPaths)
    ? ctx.renderOptions.curatedPaths.slice(0, 6)
    : [];

  return (
    <section
      className="verb-extra verb-extra--curated-paths"
      {...envProps}
      data-extra-kind="curated-paths"
    >
      <h2>{section.heading || 'Curated paths'}</h2>
      <p>
        {section.subtitle || 'Multi-tutorial missions that take you from zero to building.'}
      </p>
      {paths.length > 0 && (
        <ul className="verb-shelf__list">
          {paths.map((item, idx) => {
            const href = typeof item.href === 'string' && isSafeHref(item.href) ? item.href : null;
            if (!href) return null;
            return (
              <li key={idx}>
                <a href={href}>
                  <strong>{String(item.title || '')}</strong>
                  {typeof item.description === 'string' && item.description && (
                    <p>{item.description.slice(0, 160)}</p>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
