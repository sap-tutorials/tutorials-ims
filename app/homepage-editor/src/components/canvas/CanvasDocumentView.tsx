import { Fragment, type MouseEvent } from 'react';
import {
  isSectionActiveInWindow,
  PAGE_WORKSPACE_BY_SLUG,
  type HomepageLayoutDocument,
  type LayoutSection,
  type RenderHomepageLayoutOptions,
} from '@tutorials/homepage-layout';
import BlockChromeOverlay from '../BlockChromeOverlay';
import CanvasAnnouncementStrip from './CanvasAnnouncementStrip';
import CanvasEditorialCallout from './CanvasEditorialCallout';
import CanvasHeroBanner from './CanvasHeroBanner';
import { CanvasCustomShelf, CanvasVerbCanonicalShelf } from './CanvasShelfBlocks';
import {
  CanvasCommunityLane,
  CanvasDirectoryFooter,
  CanvasEventsBand,
  CanvasFeaturedTopicsCarousel,
  CanvasForYouRow,
  CanvasTopicClustersBand,
  CanvasVerbExtraSection,
  CanvasVerbSpine,
  CanvasVideoBand,
} from './CanvasSystemBands';
import type { CanvasRenderContext, UpdateSectionFn } from './types';

export interface CanvasDocumentViewProps {
  document: HomepageLayoutDocument;
  interactive: boolean;
  dark?: boolean;
  selectedSectionId?: string | null;
  selectedSlotId?: string | null;
  onSelectSection?: (sectionId: string) => void;
  onSelectSlot?: (sectionId: string, slotId: string) => void;
  onUpdateSection?: UpdateSectionFn;
  onMoveSection?: (sectionId: string, direction: 'up' | 'down') => void;
  onDuplicateSection?: (sectionId: string) => void;
  onToggleVisibility?: (sectionId: string) => void;
  onDeleteSection?: (sectionId: string) => void;
  onReorderShelfSlots?: (sectionId: string, activeSlotId: string, overSlotId: string) => void;
  renderOptions?: RenderHomepageLayoutOptions;
}

function renderSectionBody(section: LayoutSection, ctx: CanvasRenderContext) {
  switch (section.type) {
    case 'hero-banner':
      return <CanvasHeroBanner section={section} ctx={ctx} />;
    case 'announcement-strip':
      return <CanvasAnnouncementStrip section={section} ctx={ctx} />;
    case 'custom-shelf':
      return <CanvasCustomShelf section={section} ctx={ctx} />;
    case 'verb-canonical-shelf':
      return <CanvasVerbCanonicalShelf section={section} ctx={ctx} />;
    case 'editorial-callout':
      return <CanvasEditorialCallout section={section} ctx={ctx} />;
    case 'verb-spine':
      return <CanvasVerbSpine section={section} ctx={ctx} />;
    case 'for-you-row':
      return <CanvasForYouRow section={section} ctx={ctx} />;
    case 'events-band':
      return <CanvasEventsBand section={section} ctx={ctx} />;
    case 'video-band':
      return <CanvasVideoBand section={section} ctx={ctx} />;
    case 'featured-topics-carousel':
      return <CanvasFeaturedTopicsCarousel section={section} ctx={ctx} />;
    case 'community-lane':
      return <CanvasCommunityLane section={section} ctx={ctx} />;
    case 'topic-clusters-band':
      return <CanvasTopicClustersBand section={section} ctx={ctx} />;
    case 'directory-footer':
      return <CanvasDirectoryFooter section={section} ctx={ctx} />;
    case 'verb-extra-section':
      return <CanvasVerbExtraSection section={section} ctx={ctx} />;
    default:
      return null;
  }
}

export default function CanvasDocumentView({
  document,
  interactive,
  dark = false,
  selectedSectionId = null,
  selectedSlotId = null,
  onSelectSection,
  onSelectSlot,
  onUpdateSection,
  onMoveSection,
  onDuplicateSection,
  onToggleVisibility,
  onDeleteSection,
  onReorderShelfSlots,
  renderOptions,
}: CanvasDocumentViewProps) {
  const wsMeta = PAGE_WORKSPACE_BY_SLUG[document.pageSlug];
  const isHome = document.pageSlug === 'home';
  const verbKey = wsMeta?.verbKey ?? null;
  const includeHidden = interactive || Boolean(renderOptions?.includeHidden);
  const now = renderOptions?.now ?? new Date();

  const ctx: CanvasRenderContext = {
    pageSlug: document.pageSlug,
    verbKey,
    interactive,
    dark,
    selectedSlotId,
    onUpdateSection,
    onSelectSection,
    onSelectSlot,
    onReorderShelfSlots,
    renderOptions: {
      ...renderOptions,
      includeHidden,
      now,
      dark,
    },
  };

  // Unified click handler for the interactive WYSIWYG iframe:
  //   1. Intercepts every anchor click (`e.preventDefault()`) so the iframe never navigates.
  //   2. Selects EITHER the clicked card slot (`selectSlot`) OR the clicked section (`selectSection`)
  //      in a single dispatch — never both in sequence.
  const handleArticleClick = (e: MouseEvent<HTMLElement>) => {
    if (!interactive) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;

    if (
      target.closest('[data-testid="block-chrome-toolbar"]') ||
      target.closest('[data-card-drag-handle="true"]')
    ) {
      return;
    }

    const anchor = target.closest('a');
    if (anchor) {
      e.preventDefault();
    }

    const slotEl = target.closest<HTMLElement>('[data-slot-id]');
    const sectionEl =
      target.closest<HTMLElement>('[data-section-id]') ??
      target.closest<HTMLElement>('[data-chrome-section-id]');
    const secId =
      sectionEl?.getAttribute('data-section-id') ??
      sectionEl?.getAttribute('data-chrome-section-id');
    const slotId = slotEl?.getAttribute('data-slot-id');

    if (secId && slotId && onSelectSlot) {
      onSelectSlot(secId, slotId);
    } else if (secId && onSelectSection) {
      onSelectSection(secId);
    }
  };

  const visibleSections = includeHidden
    ? document.sections
    : document.sections.filter((s) => s.visible !== false && isSectionActiveInWindow(s, now));

  const renderedSections = visibleSections.map((section, idx) => {
    const body = renderSectionBody(section, ctx);
    if (!body) return null;

    if (!interactive) {
      return <Fragment key={section.id}>{body}</Fragment>;
    }

    return (
      <BlockChromeOverlay
        key={section.id}
        section={section}
        index={idx}
        totalCount={visibleSections.length}
        isSelected={section.id === selectedSectionId}
        onMoveUp={(id) => onMoveSection?.(id, 'up')}
        onMoveDown={(id) => onMoveSection?.(id, 'down')}
        onDuplicate={(id) => onDuplicateSection?.(id)}
        onToggleVisibility={(id) => onToggleVisibility?.(id)}
        onDelete={(id) => onDeleteSection?.(id)}
      >
        {body}
      </BlockChromeOverlay>
    );
  });

  if (isHome) {
    return (
      <article
        className={`developer-homepage${interactive ? ' hp-canvas-wysiwyg' : ''}`}
        data-page-slug="home"
        onClick={handleArticleClick}
      >
        <div className="personalized-badge-slot" data-testid="personalized-badge-slot" hidden />
        {renderedSections}
      </article>
    );
  }

  const verbLower = (verbKey || document.pageSlug.replace(/^verb-/, '')).toLowerCase();
  return (
    <article
      className={`verb-page${interactive ? ' hp-canvas-wysiwyg' : ''}`}
      data-verb={verbLower}
      data-page-slug={document.pageSlug}
      onClick={handleArticleClick}
    >
      {renderedSections}
    </article>
  );
}
