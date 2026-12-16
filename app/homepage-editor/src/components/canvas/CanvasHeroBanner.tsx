import {
  isApprovedHeroTheme,
  isSafeHref,
  type HeroBannerSection,
} from '@tutorials/homepage-layout';
import PlainTextEditable from '../PlainTextEditable';
import { buildSectionEnvelopeProps, type CanvasRenderContext } from './types';

export interface CanvasHeroBannerProps {
  section: HeroBannerSection;
  ctx: CanvasRenderContext;
}

export default function CanvasHeroBanner({ section, ctx }: CanvasHeroBannerProps) {
  const variant = section.variant || 'compact-gateway';
  const theme = isApprovedHeroTheme(section.theme) ? section.theme : 'sap-horizon-default';
  const isVerbHeader = variant === 'verb-header';
  const titleId = `hp-hero-title-${section.id}`;
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const darkAttr = ctx.dark ? { 'data-dark': '' } : {};

  const commitField = (
    field: 'headline' | 'subtitle' | 'badgeText',
    nextValue: string,
  ) => {
    if (!ctx.onUpdateSection) return;
    ctx.onUpdateSection<HeroBannerSection>(
      section.id,
      (sec) => {
        const trimmed = nextValue.trim();
        if (field === 'headline') {
          if (!trimmed || trimmed === sec.headline) return sec;
          return { ...sec, headline: trimmed };
        }
        const nextOpt = trimmed || undefined;
        if (nextOpt === sec[field]) return sec;
        return { ...sec, [field]: nextOpt };
      },
      { coalesceKey: `inline:${section.id}:${field}` },
    );
  };

  const commitCtaLabel = (ctaKey: 'primaryCta' | 'secondaryCta', nextValue: string) => {
    if (!ctx.onUpdateSection) return;
    ctx.onUpdateSection<HeroBannerSection>(
      section.id,
      (sec) => {
        const current = sec[ctaKey];
        if (!current) return sec;
        const trimmed = nextValue.trim();
        if (!trimmed || trimmed === current.label) return sec;
        return { ...sec, [ctaKey]: { ...current, label: trimmed } };
      },
      { coalesceKey: `inline:${section.id}:${ctaKey}.label` },
    );
  };

  // Optional verb whyItMatters paragraphs
  let whyParagraphs: string[] = [];
  if (
    section.showVerbWhyItMatters &&
    ctx.verbKey &&
    Array.isArray(ctx.renderOptions?.verbDefinitions)
  ) {
    const def = ctx.renderOptions.verbDefinitions.find((v) => v && v.verbKey === ctx.verbKey);
    const whyText = typeof def?.whyItMatters === 'string' ? def.whyItMatters.trim() : '';
    if (whyText) {
      whyParagraphs = whyText
        .split(/\n\n+/)
        .map((p) => p.trim())
        .filter(Boolean);
    }
  }

  const primaryHref =
    section.primaryCta && isSafeHref(section.primaryCta.href) ? section.primaryCta.href : null;
  const secondaryHref =
    section.secondaryCta && isSafeHref(section.secondaryCta.href)
      ? section.secondaryCta.href
      : null;

  const visualSrc =
    section.heroVisual &&
    isSafeHref(section.heroVisual.src) &&
    section.heroVisual.imageAlt?.trim()
      ? section.heroVisual.src
      : null;

  const innerContent = (
    <div className="hp-hero-block__inner">
      <div className="hp-hero-block__content">
        {section.badgeText?.trim() && (
          <PlainTextEditable
            as="span"
            className="hp-hero-block__badge"
            value={section.badgeText.trim()}
            allowEmpty
            maxLength={32}
            ariaLabel="Hero badge text"
            testId={`inline-hero-badge-${section.id}`}
            interactive={ctx.interactive}
            onCommit={(next) => commitField('badgeText', next)}
          />
        )}

        <PlainTextEditable
          as="h1"
          id={titleId}
          className="hp-hero-block__headline"
          value={section.headline}
          maxLength={90}
          ariaLabel="Hero headline"
          testId={`inline-hero-headline-${section.id}`}
          interactive={ctx.interactive}
          onCommit={(next) => commitField('headline', next)}
        />

        {section.subtitle?.trim() && (
          <PlainTextEditable
            as="p"
            className={
              isVerbHeader
                ? 'verb-page__hero-tagline hp-hero-block__subtitle'
                : 'hp-hero-block__subtitle'
            }
            value={section.subtitle.trim()}
            multiline
            allowEmpty
            maxLength={220}
            ariaLabel="Hero subtitle"
            testId={`inline-hero-subtitle-${section.id}`}
            interactive={ctx.interactive}
            onCommit={(next) => commitField('subtitle', next)}
          />
        )}

        {whyParagraphs.length > 0 && (
          <div className="verb-page__hero-why">
            {whyParagraphs.map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </div>
        )}

        {(primaryHref || secondaryHref) && (
          <div className="hp-hero-block__actions">
            {primaryHref &&
              section.primaryCta &&
              (ctx.interactive ? (
                <span
                  role="link"
                  className="hp-hero-block__cta hp-hero-block__cta--primary"
                  data-href={primaryHref}
                >
                  <PlainTextEditable
                    as="span"
                    value={section.primaryCta.label.trim()}
                    maxLength={32}
                    ariaLabel="Primary CTA label"
                    testId={`inline-hero-primary-cta-${section.id}`}
                    interactive
                    onCommit={(next) => commitCtaLabel('primaryCta', next)}
                  />
                </span>
              ) : (
                <a
                  className="hp-hero-block__cta hp-hero-block__cta--primary"
                  href={primaryHref}
                  target={primaryHref.startsWith('https://') ? '_blank' : undefined}
                  rel={primaryHref.startsWith('https://') ? 'noopener' : undefined}
                >
                  <PlainTextEditable
                    as="span"
                    value={section.primaryCta.label.trim()}
                    maxLength={32}
                    ariaLabel="Primary CTA label"
                    interactive={false}
                  />
                </a>
              ))}
            {secondaryHref &&
              section.secondaryCta &&
              (ctx.interactive ? (
                <span
                  role="link"
                  className="hp-hero-block__cta hp-hero-block__cta--secondary"
                  data-href={secondaryHref}
                >
                  <PlainTextEditable
                    as="span"
                    value={section.secondaryCta.label.trim()}
                    maxLength={32}
                    ariaLabel="Secondary CTA label"
                    testId={`inline-hero-secondary-cta-${section.id}`}
                    interactive
                    onCommit={(next) => commitCtaLabel('secondaryCta', next)}
                  />
                </span>
              ) : (
                <a
                  className="hp-hero-block__cta hp-hero-block__cta--secondary"
                  href={secondaryHref}
                  target={secondaryHref.startsWith('https://') ? '_blank' : undefined}
                  rel={secondaryHref.startsWith('https://') ? 'noopener' : undefined}
                >
                  <PlainTextEditable
                    as="span"
                    value={section.secondaryCta.label.trim()}
                    maxLength={32}
                    ariaLabel="Secondary CTA label"
                    interactive={false}
                  />
                </a>
              ))}
          </div>
        )}
      </div>

      {visualSrc && section.heroVisual && (
        <div className="hp-hero-block__visual">
          <img
            src={visualSrc}
            alt={section.heroVisual.imageAlt.trim()}
            loading="eager"
          />
        </div>
      )}
    </div>
  );

  if (isVerbHeader) {
    return (
      <header
        className={`verb-page__hero hp-hero-block hp-hero-block--${variant}`}
        {...envProps}
        data-hero-variant={variant}
        data-hp-theme={theme}
        {...darkAttr}
      >
        {innerContent}
      </header>
    );
  }

  return (
    <section
      className={`hp-hero hp-hero-block hp-hero-block--${variant}`}
      {...envProps}
      data-hero-variant={variant}
      data-hp-theme={theme}
      {...darkAttr}
      aria-labelledby={titleId}
    >
      {innerContent}
    </section>
  );
}
