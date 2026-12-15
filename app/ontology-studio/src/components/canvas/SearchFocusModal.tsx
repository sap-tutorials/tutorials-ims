import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@ui5/webcomponents-react/Icon';
import searchIcon from '@ui5/webcomponents-icons/dist/search.js';
import { compactIri } from '@tutorials/ontology/constants.js';
import { useOntologyStore } from '../../store/useOntologyStore';
import { computeVisibleClassIris, resolveActiveDiagram } from '../../lib/graph-projection';
import { findSubjectLine } from '../../editor/turtle-language';

export interface SearchFocusItem {
  kind: 'class' | 'objectProperty';
  iri: string;
  curie: string;
  label: string;
  subtitle: string;
  hiddenInLens: boolean;
  searchHaystack: string;
}

export interface SearchFocusModalProps {
  open: boolean;
  onClose: () => void;
}

export default function SearchFocusModal({ open, onClose }: SearchFocusModalProps) {
  const classes = useOntologyStore((s) => s.classes);
  const objectProperties = useOntologyStore((s) => s.objectProperties);
  const prefixes = useOntologyStore((s) => s.prefixes);
  const diagrams = useOntologyStore((s) => s.diagrams);
  const activeLensKey = useOntologyStore((s) => s.activeLensKey);
  const expandedIris = useOntologyStore((s) => s.expandedIris);
  const turtleSource = useOntologyStore((s) => s.turtleSource);
  const requestFocusIri = useOntologyStore((s) => s.requestFocusIri);
  const requestRevealLine = useOntologyStore((s) => s.requestRevealLine);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const visibleIris = useMemo(() => {
    const activeDiagram = resolveActiveDiagram(diagrams, activeLensKey);
    return computeVisibleClassIris(classes, activeDiagram, expandedIris);
  }, [classes, diagrams, activeLensKey, expandedIris]);

  const allItems = useMemo<SearchFocusItem[]>(() => {
    const items: SearchFocusItem[] = [];
    for (const cls of classes) {
      const propNames = cls.properties.map((p) => p.pathCurie).join(' ');
      items.push({
        kind: 'class',
        iri: cls.iri,
        curie: cls.curie,
        label: cls.label,
        subtitle: cls.comment || `${cls.properties.length} properties`,
        hiddenInLens: !visibleIris.has(cls.iri),
        searchHaystack: `${cls.curie} ${cls.label} ${cls.comment} ${cls.iri} ${propNames}`.toLowerCase(),
      });
    }
    for (const prop of objectProperties) {
      const doms = prop.domains.map((d) => compactIri(d, prefixes)).join(' | ') || '*';
      const rngs = prop.ranges.map((r) => compactIri(r, prefixes)).join(' | ') || '*';
      const anyEndpointHidden =
        prop.domains.some((d) => !visibleIris.has(d)) ||
        prop.ranges.some((r) => !visibleIris.has(r));
      items.push({
        kind: 'objectProperty',
        iri: prop.iri,
        curie: prop.curie,
        label: prop.label,
        subtitle: `${doms} → ${rngs}`,
        hiddenInLens: anyEndpointHidden,
        searchHaystack: `${prop.curie} ${prop.label} ${prop.comment} ${doms} ${rngs}`.toLowerCase(),
      });
    }
    return items;
  }, [classes, objectProperties, prefixes, visibleIris]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    const terms = q.split(/\s+/).filter(Boolean);
    return allItems.filter((item) => terms.every((t) => item.searchHaystack.includes(t)));
  }, [allItems, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(0);
    }
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  const selectItem = (item: SearchFocusItem) => {
    requestFocusIri(item.iri);
    const line = findSubjectLine(turtleSource, item.curie, item.iri);
    requestRevealLine(line, 1);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filtered.length > 0) setActiveIndex((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filtered.length > 0) setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[activeIndex];
      if (target) selectItem(target);
    }
  };

  return (
    <div
      className="search-focus-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Search Ontology Classes and Properties"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div className="search-focus-panel" onClick={(e) => e.stopPropagation()}>
        <div className="search-focus-input-row">
          <Icon name={searchIcon} className="search-focus-icon" />
          <input
            ref={inputRef}
            type="text"
            className="search-focus-input"
            placeholder="Jump to class or object property (e.g. Concept, partOfPortfolio, TechEd)…"
            aria-label="Search classes and object properties"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
          />
          <kbd className="search-focus-kbd">ESC</kbd>
        </div>

        <div className="search-focus-list" role="listbox" aria-label="Search results">
          {filtered.length === 0 ? (
            <div className="search-focus-empty">
              No matching classes or object properties in this ontology.
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={`${item.kind}::${item.iri}`}
                type="button"
                role="option"
                aria-selected={idx === activeIndex}
                className={`search-focus-row ${
                  idx === activeIndex ? 'search-focus-row-active' : ''
                }`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => selectItem(item)}
              >
                <span className={`search-focus-kind search-focus-kind-${item.kind}`}>
                  {item.kind === 'class' ? 'Class' : 'Edge'}
                </span>
                <div className="search-focus-copy">
                  <div className="search-focus-title">
                    <span className="search-focus-curie">{item.curie}</span>
                    <span className="search-focus-label">{item.label}</span>
                  </div>
                  <div className="search-focus-sub">{item.subtitle}</div>
                </div>
                {item.hiddenInLens && (
                  <span className="search-focus-hidden-pill">Hidden in lens · reveal</span>
                )}
              </button>
            ))
          )}
        </div>

        <div className="search-focus-footer">
          <span>↑↓ Navigate</span>
          <span>↵ Focus on Canvas &amp; Jump in Turtle</span>
          <span>{filtered.length} matches</span>
        </div>
      </div>
    </div>
  );
}
