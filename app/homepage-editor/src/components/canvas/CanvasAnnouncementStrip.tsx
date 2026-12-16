import {
  isApprovedHeroTheme,
  isSafeHref,
  type AnnouncementStripSection,
} from '@tutorials/homepage-layout';
import PlainTextEditable from '../PlainTextEditable';
import { buildSectionEnvelopeProps, type CanvasRenderContext } from './types';

export interface CanvasAnnouncementStripProps {
  section: AnnouncementStripSection;
  ctx: CanvasRenderContext;
}

export default function CanvasAnnouncementStrip({ section, ctx }: CanvasAnnouncementStripProps) {
  const theme = isApprovedHeroTheme(section.theme) ? section.theme : 'sap-horizon-default';
  const liveSource = section.liveStatusSource || 'manual';
  const ctaHref = section.ctaHref && isSafeHref(section.ctaHref) ? section.ctaHref : null;
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const darkAttr = ctx.dark ? { 'data-dark': '' } : {};

  let extraClass = '';
  const liveAttrs: Record<string, string> = {
    'data-live-source': liveSource,
  };
  if (liveSource === 'devtoberfest') {
    extraClass = ' hp-dtf-banner';
    liveAttrs['data-app'] = 'devtoberfest-banner';
    liveAttrs['data-api'] = '/api/devtoberfest/status';
    liveAttrs['data-href'] = ctaHref || '/devtoberfest/';
  } else if (liveSource === 'teched') {
    extraClass = ' hp-te-banner';
    liveAttrs['data-app'] = 'teched-banner';
    liveAttrs['data-api'] = '/api/teched/event-status';
    liveAttrs['data-href'] = ctaHref || '/teched/';
  }

  const commitField = (
    field: 'message' | 'badgeText' | 'ctaLabel',
    nextValue: string,
  ) => {
    if (!ctx.onUpdateSection) return;
    ctx.onUpdateSection<AnnouncementStripSection>(
      section.id,
      (sec) => {
        const trimmed = nextValue.trim();
        if (field === 'message') {
          if (!trimmed || trimmed === sec.message) return sec;
          return { ...sec, message: trimmed };
        }
        const nextOpt = trimmed || undefined;
        if (nextOpt === sec[field]) return sec;
        return { ...sec, [field]: nextOpt };
      },
      { coalesceKey: `inline:${section.id}:${field}` },
    );
  };

  return (
    <aside
      className={`hp-announcement${extraClass}`}
      {...envProps}
      {...liveAttrs}
      data-hp-theme={theme}
      {...darkAttr}
      aria-label="Announcement"
    >
      <div className="hp-announcement__inner">
        {section.badgeText?.trim() && (
          <PlainTextEditable
            as="span"
            className="hp-announcement__badge"
            value={section.badgeText.trim()}
            allowEmpty
            maxLength={24}
            ariaLabel="Announcement badge"
            testId={`inline-announcement-badge-${section.id}`}
            interactive={ctx.interactive}
            onCommit={(next) => commitField('badgeText', next)}
          />
        )}

        <PlainTextEditable
          as="p"
          className="hp-announcement__message"
          dataRole="msg"
          value={section.message}
          maxLength={160}
          ariaLabel="Announcement message"
          testId={`inline-announcement-message-${section.id}`}
          interactive={ctx.interactive}
          onCommit={(next) => commitField('message', next)}
        />

        {liveSource !== 'manual' && (
          <span className="hp-announcement__window" data-role="window" />
        )}

        {section.ctaLabel?.trim() &&
          ctaHref &&
          (ctx.interactive ? (
            <span role="link" className="hp-announcement__cta" data-href={ctaHref}>
              <PlainTextEditable
                as="span"
                value={section.ctaLabel.trim()}
                allowEmpty
                maxLength={32}
                ariaLabel="Announcement CTA label"
                testId={`inline-announcement-cta-${section.id}`}
                interactive
                onCommit={(next) => commitField('ctaLabel', next)}
              />
              {' \u2192'}
            </span>
          ) : (
            <a
              className="hp-announcement__cta"
              href={ctaHref}
              target={ctaHref.startsWith('https://') ? '_blank' : undefined}
              rel={ctaHref.startsWith('https://') ? 'noopener' : undefined}
            >
              <PlainTextEditable
                as="span"
                value={section.ctaLabel.trim()}
                maxLength={32}
                ariaLabel="Announcement CTA label"
                interactive={false}
              />
              {' \u2192'}
            </a>
          ))}

        {section.dismissible !== false && (
          <button
            type="button"
            className="hp-announcement__dismiss"
            data-action="dismiss-announcement"
            aria-label="Dismiss announcement"
            onClick={(e) => {
              if (ctx.interactive) e.preventDefault();
            }}
          >
            &times;
          </button>
        )}
      </div>
    </aside>
  );
}
