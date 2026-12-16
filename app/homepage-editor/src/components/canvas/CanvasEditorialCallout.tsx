import {
  groupQuickLinks,
  isApprovedHeroTheme,
  isSafeHref,
  type EditorialCalloutSection,
} from '@tutorials/homepage-layout';
import PlainTextEditable from '../PlainTextEditable';
import { buildSectionEnvelopeProps, type CanvasRenderContext } from './types';

export interface CanvasEditorialCalloutProps {
  section: EditorialCalloutSection;
  ctx: CanvasRenderContext;
}

export default function CanvasEditorialCallout({ section, ctx }: CanvasEditorialCalloutProps) {
  const theme = isApprovedHeroTheme(section.theme) ? section.theme : 'sap-slate-subtle';
  const titleId = `hp-editorial-title-${section.id}`;
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const darkAttr = ctx.dark ? { 'data-dark': '' } : {};
  const quickLinkGroups = groupQuickLinks(section.quickLinks);

  const commitField = (field: 'heading' | 'leadText', nextValue: string) => {
    if (!ctx.onUpdateSection) return;
    ctx.onUpdateSection<EditorialCalloutSection>(
      section.id,
      (sec) => {
        const trimmed = nextValue.trim();
        if (!trimmed || trimmed === sec[field]) return sec;
        return {
          ...sec,
          [field]: trimmed,
        };
      },
      { coalesceKey: `inline:${section.id}:${field}` },
    );
  };

  return (
    <section
      className="hp-band hp-editorial-callout"
      {...envProps}
      data-hp-theme={theme}
      {...darkAttr}
      aria-labelledby={titleId}
    >
      <div className="hp-editorial-callout__header">
        <PlainTextEditable
          as="h2"
          id={titleId}
          className="hp-editorial-callout__heading"
          value={section.heading}
          maxLength={120}
          ariaLabel="Editorial callout heading"
          testId={`inline-editorial-heading-${section.id}`}
          interactive={ctx.interactive}
          onCommit={(next) => commitField('heading', next)}
        />
        <PlainTextEditable
          as="p"
          className="hp-editorial-callout__lead"
          value={section.leadText}
          multiline
          maxLength={600}
          ariaLabel="Editorial callout lead text"
          testId={`inline-editorial-lead-${section.id}`}
          interactive={ctx.interactive}
          onCommit={(next) => commitField('leadText', next)}
        />
      </div>

      {section.stepsOrPillars.length > 0 && (
        <div className="hp-editorial-callout__steps">
          {section.stepsHeading?.trim() && (
            <h3 className="hp-editorial-callout__subheading">{section.stepsHeading.trim()}</h3>
          )}
          <ol className="hp-editorial-callout__steps-grid">
            {section.stepsOrPillars.map((step, i) => {
              const safeHref = step.href && isSafeHref(step.href) ? step.href : null;
              return (
                <li key={`${step.title}-${i}`} className="hp-editorial-callout__step">
                  {step.stepNumber?.trim() && (
                    <span className="hp-editorial-callout__step-num">
                      {step.stepNumber.trim()}
                    </span>
                  )}
                  <strong className="hp-editorial-callout__step-title">
                    {safeHref ? (
                      <a
                        href={safeHref}
                        target={safeHref.startsWith('https://') ? '_blank' : undefined}
                        rel={safeHref.startsWith('https://') ? 'noopener' : undefined}
                      >
                        {step.title}
                      </a>
                    ) : (
                      step.title
                    )}
                  </strong>
                  <p className="hp-editorial-callout__step-desc">{step.description}</p>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {section.comparisonRows.length > 0 && (
        <div className="hp-editorial-callout__comparison">
          {section.comparisonHeading?.trim() && (
            <h3 className="hp-editorial-callout__subheading">
              {section.comparisonHeading.trim()}
            </h3>
          )}
          <div className="hp-editorial-callout__table-wrap">
            <table className="hp-editorial-callout__table">
              <thead>
                <tr>
                  <th scope="col">Path</th>
                  <th scope="col">When to choose</th>
                  <th scope="col">Guide</th>
                </tr>
              </thead>
              <tbody>
                {section.comparisonRows.map((row, i) => {
                  const safeHref = isSafeHref(row.guideHref) ? row.guideHref : null;
                  return (
                    <tr key={`${row.path}-${i}`}>
                      <td>
                        <strong>{row.path}</strong>
                      </td>
                      <td>{row.whenToChoose}</td>
                      <td>
                        {safeHref ? (
                          <a
                            href={safeHref}
                            target={safeHref.startsWith('https://') ? '_blank' : undefined}
                            rel={safeHref.startsWith('https://') ? 'noopener' : undefined}
                          >
                            {row.guideLabel}
                          </a>
                        ) : (
                          row.guideLabel
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {quickLinkGroups.length > 0 && (
        <div className="hp-editorial-callout__quicklinks">
          {section.quickLinksHeading?.trim() && (
            <h3 className="hp-editorial-callout__subheading">
              {section.quickLinksHeading.trim()}
            </h3>
          )}
          <div className="hp-editorial-callout__ql-groups">
            {quickLinkGroups.map((grp, gIdx) => (
              <div key={`${grp.groupLabel}-${gIdx}`} className="hp-editorial-callout__ql-group">
                {grp.groupLabel && (
                  <span className="hp-editorial-callout__ql-group-label">{grp.groupLabel}</span>
                )}
                <ul className="hp-editorial-callout__ql-list">
                  {grp.links.map((link, lIdx) => {
                    const safeHref = isSafeHref(link.href) ? link.href : null;
                    return (
                      <li key={`${link.label}-${lIdx}`}>
                        {safeHref ? (
                          <a
                            className="hp-editorial-callout__ql-chip"
                            href={safeHref}
                            target={safeHref.startsWith('https://') ? '_blank' : undefined}
                            rel={safeHref.startsWith('https://') ? 'noopener' : undefined}
                          >
                            {link.label}
                          </a>
                        ) : (
                          <span className="hp-editorial-callout__ql-chip">{link.label}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {section.footerNote?.trim() && (
        <p className="hp-editorial-callout__footer">{section.footerNote.trim()}</p>
      )}
    </section>
  );
}
