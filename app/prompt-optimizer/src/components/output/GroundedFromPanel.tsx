import { Tag } from '@ui5/webcomponents-react';
import type { PromptOptimizationResult } from '../../api/prompt-optimizer-api';

interface Props {
  result: PromptOptimizationResult;
}

export function GroundedFromPanel({ result }: Props) {
  return (
    <div data-testid="grounded-from-panel">
      <div style={{ marginBottom: '0.9rem' }}>
        <h3 className="po-card__title" style={{ marginBottom: '0.45rem' }}>
          Grounded From developers.sap.com ({result.groundedFrom.length})
        </h3>
        {result.groundedFrom.length === 0 ? (
          <p className="po-muted">
            No published tutorial or concept citations matched yet. Add more specific SAP technology terms or pillars.
          </p>
        ) : (
          <div className="po-citation-grid">
            {result.groundedFrom.map((item) => (
              <a
                key={`${item.contentType}-${item.slug}`}
                className="po-citation-card"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                data-testid={`citation-${item.slug}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.3rem' }}>
                  <Tag design={item.contentType === 'tutorial' ? 'Information' : item.contentType === 'mission' ? 'Positive' : 'Neutral'}>
                    {item.contentType}
                  </Tag>
                  <span className="po-muted" style={{ fontSize: '0.74rem' }}>
                    {Math.round(Number(item.score || 0) * 100)}% match
                  </span>
                </div>
                <strong style={{ fontSize: '0.86rem', color: 'var(--po-brand)' }}>
                  {item.title} ↗
                </strong>
                {item.summary && (
                  <span className="po-muted" style={{ fontSize: '0.78rem', lineHeight: 1.4 }}>
                    {item.summary}
                  </span>
                )}
              </a>
            ))}
          </div>
        )}
      </div>

      {result.prerequisites.length > 0 && (
        <div style={{ marginBottom: '0.9rem' }}>
          <h3 className="po-card__title" style={{ marginBottom: '0.45rem' }}>
            Knowledge Graph Prerequisites ({result.prerequisites.length})
          </h3>
          <div className="po-chip-group">
            {result.prerequisites.map((pre) => (
              <a
                key={pre.slug}
                href={pre.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: 'none' }}
              >
                <Tag design="Information">{pre.name} ↗</Tag>
              </a>
            ))}
          </div>
        </div>
      )}

      {result.concepts.length > 0 && (
        <div>
          <h3 className="po-card__title" style={{ marginBottom: '0.45rem' }}>
            Matched Canonical Concepts ({result.concepts.length})
          </h3>
          <div className="po-chip-group">
            {result.concepts.map((c) => (
              <a
                key={c.slug}
                href={c.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{ textDecoration: 'none' }}
              >
                <Tag design="Neutral">{c.name} ↗</Tag>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
