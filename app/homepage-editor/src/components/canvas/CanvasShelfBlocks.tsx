import { createElement, useCallback, useState, type ReactNode } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  horizontalListSortingStrategy,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  formatBadgeLabel,
  getCanonicalShelfMeta,
  isSafeHref,
  resolveCanonicalShelfCards,
  resolveCustomShelfCards,
  type CustomShelfSection,
  type ResolvedCardDisplay,
  type ShelfVariant,
  type VerbCanonicalShelfSection,
} from '@tutorials/homepage-layout';
import PlainTextEditable from '../PlainTextEditable';
import { buildSectionEnvelopeProps, type CanvasRenderContext } from './types';

function LoginLockGlyph() {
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

function Ui5Icon({ name, className }: { name: string; className?: string }) {
  return createElement('ui5-icon', {
    name,
    class: className,
    'aria-hidden': 'true',
  });
}

function renderCustomCardBody(card: ResolvedCardDisplay, isFeatured: boolean) {
  const ctaText = card.ctaLabel || (isFeatured ? 'Explore' : null);
  return (
    <>
      {card.thumbnail && (
        <div className="hp-card__media">
          <img src={card.thumbnail} alt={card.imageAlt || card.title} loading="lazy" />
        </div>
      )}
      <div className="hp-card__body">
        {(card.badge || card.requiresLogin) && (
          <div className="hp-card__meta">
            {card.badge && (
              <span className={`badge badge--${card.badge.toLowerCase()}`}>
                {formatBadgeLabel(card.badge)}
              </span>
            )}
            {card.requiresLogin && <LoginLockGlyph />}
          </div>
        )}
        <strong className="hp-card__title">{card.title}</strong>
        {card.summary && <p className="hp-card__summary">{card.summary}</p>}
        {ctaText && <span className="hp-card__cta">{`${ctaText} \u2192`}</span>}
      </div>
    </>
  );
}

function renderCanonicalCardBody(card: ResolvedCardDisplay, isFeatured: boolean) {
  const ctaText = card.ctaLabel || (isFeatured ? 'Open resource' : null);
  return (
    <>
      {card.thumbnail && (
        <div className="hp-card__media">
          <img src={card.thumbnail} alt={card.imageAlt || card.title} loading="lazy" />
        </div>
      )}
      <div className="hp-card__body">
        <strong className="hp-card__title">{card.title}</strong>
        {card.badge && (
          <>
            {' '}
            <span className={`badge badge--${card.badge.toLowerCase()}`}>
              {formatBadgeLabel(card.badge)}
            </span>
          </>
        )}
        {card.requiresLogin && (
          <>
            {' '}
            <LoginLockGlyph />
          </>
        )}
        {card.summary && <p className="hp-card__summary">{card.summary}</p>}
        {ctaText && <span className="hp-card__cta">{`${ctaText} \u2192`}</span>}
      </div>
    </>
  );
}

/**
 * Interactive-only `@dnd-kit` card list wrapper.
 * NEVER mounted when `ctx.interactive === false`, preserving 100% normalized
 * outerHTML parity with `ssr-renderer.js`.
 */
function InteractiveSortableCardList({
  sectionId,
  variant,
  listClassName,
  slotIds,
  onReorder,
  children,
}: {
  sectionId: string;
  variant: ShelfVariant;
  listClassName: string;
  slotIds: string[];
  onReorder?: (sectionId: string, activeSlotId: string, overSlotId: string) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const [a11yContainer, setA11yContainer] = useState<HTMLElement | undefined>(undefined);
  const bindListRef = useCallback((el: HTMLUListElement | null) => {
    const body = el?.ownerDocument?.body ?? undefined;
    setA11yContainer((prev) => (prev === body ? prev : body));
  }, []);

  const strategy =
    variant === 'horizontal-carousel' ? horizontalListSortingStrategy : rectSortingStrategy;

  const handleDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (overId && activeId !== overId && onReorder) {
      onReorder(sectionId, activeId, overId);
    }
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={a11yContainer ? { container: a11yContainer } : undefined}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={slotIds} strategy={strategy}>
        <ul
          ref={bindListRef}
          className={listClassName}
          data-dnd-strategy={variant === 'horizontal-carousel' ? 'horizontal' : 'rect'}
        >
          {children}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function SortableCustomCardItem({
  card,
  liClass,
  inner,
}: {
  card: ResolvedCardDisplay;
  liClass: string;
  inner: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.slotId,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={[liClass, 'hp-card--sortable', isDragging ? 'hp-card--dragging' : '']
        .filter(Boolean)
        .join(' ')}
      data-slot-id={card.slotId}
      data-card-kind={card.kind}
    >
      <button
        type="button"
        className="hp-card-drag-handle"
        data-card-drag-handle="true"
        data-testid={`canvas-card-drag-${card.slotId}`}
        aria-label={`Drag card ${card.title}`}
        title="Drag to reorder card"
        {...attributes}
        {...listeners}
      >
        ⋮⋮
      </button>
      {card.safeHref ? (
        <a
          className="hp-card__link"
          href={card.safeHref}
          target={card.isExternal ? '_blank' : undefined}
          rel={card.isExternal ? 'noopener' : undefined}
        >
          {inner}
        </a>
      ) : (
        <div className="hp-card__link">{inner}</div>
      )}
    </li>
  );
}

function SortableCanonicalCardItem({
  card,
  entryId,
  liClass,
  inner,
}: {
  card: ResolvedCardDisplay;
  entryId: string;
  liClass: string;
  inner: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: card.slotId,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      data-island="link-explainer-popover"
      data-slot-id={card.slotId}
      data-entry-id={entryId}
      data-shelf-entry-id={entryId}
      data-title={card.title}
      data-tagline={card.tagline}
      data-why-it-matters={card.whyItMatters}
      data-description={card.summary}
      data-href={card.safeHref || ''}
      data-is-external={card.isExternal ? 'true' : 'false'}
      data-requires-login={card.requiresLogin ? 'true' : 'false'}
      data-badge={card.badge || undefined}
      className={[liClass, 'hp-card--sortable', isDragging ? 'hp-card--dragging' : '']
        .filter(Boolean)
        .join(' ')}
    >
      <button
        type="button"
        className="hp-card-drag-handle"
        data-card-drag-handle="true"
        data-testid={`canvas-card-drag-${card.slotId}`}
        aria-label={`Drag card ${card.title}`}
        title="Drag to reorder card"
        {...attributes}
        {...listeners}
      >
        ⋮⋮
      </button>
      {card.safeHref ? (
        <a
          className="hp-card__link"
          href={card.safeHref}
          target={card.isExternal ? '_blank' : undefined}
          rel={card.isExternal ? 'noopener' : undefined}
        >
          {inner}
        </a>
      ) : (
        <div className="hp-card__link">{inner}</div>
      )}
    </li>
  );
}

export function CanvasCustomShelf({
  section,
  ctx,
}: {
  section: CustomShelfSection;
  ctx: CanvasRenderContext;
}) {
  const variant = section.variant || 'highlight-grid-3';
  const density = section.density || 'comfortable';
  const dataMode = section.dataMode || 'manual';
  const { cards, shouldHideEmpty } = resolveCustomShelfCards(section, ctx.renderOptions);

  if (shouldHideEmpty && !ctx.interactive) {
    return null;
  }

  const titleId = `hp-shelf-title-${section.id}`;
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const viewAllHref =
    section.viewAll && isSafeHref(section.viewAll.href) ? section.viewAll.href : null;
  const listClassName = `hp-shelf__items hp-shelf__items--${variant}`;
  const enableCardDnd = ctx.interactive && dataMode === 'manual' && cards.every((c) => Boolean(c.slotId));

  const commitField = (field: 'title' | 'subtitle', nextValue: string) => {
    if (!ctx.onUpdateSection) return;
    ctx.onUpdateSection<CustomShelfSection>(
      section.id,
      (sec) => {
        const trimmed = nextValue.trim();
        if (field === 'title') {
          if (!trimmed || trimmed === sec.title) return sec;
          return { ...sec, title: trimmed };
        }
        const nextOpt = trimmed || undefined;
        if (nextOpt === sec.subtitle) return sec;
        return { ...sec, subtitle: nextOpt };
      },
      { coalesceKey: `inline:${section.id}:${field}` },
    );
  };

  return (
    <section
      className={`hp-band hp-shelf hp-shelf--${variant} hp-shelf--density-${density}`}
      {...envProps}
      data-shelf-variant={variant}
      data-shelf-density={density}
      data-shelf-mode={dataMode}
      aria-labelledby={titleId}
    >
      <div className="hp-shelf__header">
        <div className="hp-shelf__heading-group">
          <h2 id={titleId} className="hp-band__title hp-shelf__title">
            {section.iconName?.trim() && (
              <Ui5Icon name={section.iconName.trim()} className="hp-shelf__icon" />
            )}
            <PlainTextEditable
              as="span"
              value={section.title}
              maxLength={80}
              ariaLabel="Shelf title"
              testId={`inline-shelf-title-${section.id}`}
              interactive={ctx.interactive}
              onCommit={(next) => commitField('title', next)}
            />
          </h2>
          {section.subtitle?.trim() && (
            <PlainTextEditable
              as="p"
              className="hp-shelf__subtitle"
              value={section.subtitle.trim()}
              multiline
              allowEmpty
              maxLength={180}
              ariaLabel="Shelf subtitle"
              testId={`inline-shelf-subtitle-${section.id}`}
              interactive={ctx.interactive}
              onCommit={(next) => commitField('subtitle', next)}
            />
          )}
        </div>

        {viewAllHref && section.viewAll && (
          <a
            className="hp-shelf__view-all"
            href={viewAllHref}
            target={viewAllHref.startsWith('https://') ? '_blank' : undefined}
            rel={viewAllHref.startsWith('https://') ? 'noopener' : undefined}
          >
            {`${section.viewAll.label.trim()} \u2192`}
          </a>
        )}
      </div>

      {cards.length > 0 ? (
        enableCardDnd ? (
          <InteractiveSortableCardList
            sectionId={section.id}
            variant={variant}
            listClassName={listClassName}
            slotIds={cards.map((c) => c.slotId)}
            onReorder={ctx.onReorderShelfSlots}
          >
            {cards.map((card, idx) => {
              const isFeatured = variant === 'split-feature-banner' && idx === 0;
              const isCardSelected =
                ctx.interactive && Boolean(card.slotId) && ctx.selectedSlotId === card.slotId;
              const liClass = [
                'hp-shelf__item',
                'hp-card',
                isFeatured ? 'hp-card--featured' : '',
                isCardSelected ? 'hp-card--selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              const inner = renderCustomCardBody(card, isFeatured);
              return (
                <SortableCustomCardItem
                  key={card.slotId}
                  card={card}
                  liClass={liClass}
                  inner={inner}
                />
              );
            })}
          </InteractiveSortableCardList>
        ) : (
          <ul className={listClassName}>
            {cards.map((card, idx) => {
              const isFeatured = variant === 'split-feature-banner' && idx === 0;
              const isCardSelected =
                ctx.interactive && Boolean(card.slotId) && ctx.selectedSlotId === card.slotId;
              const liClass = [
                'hp-shelf__item',
                'hp-card',
                isFeatured ? 'hp-card--featured' : '',
                isCardSelected ? 'hp-card--selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              const inner = renderCustomCardBody(card, isFeatured);

              return (
                <li
                  key={card.slotId || `${card.refSlugOrId}-${idx}`}
                  className={liClass}
                  data-slot-id={card.slotId}
                  data-card-kind={card.kind}
                >
                  {card.safeHref ? (
                    <a
                      className="hp-card__link"
                      href={card.safeHref}
                      target={card.isExternal ? '_blank' : undefined}
                      rel={card.isExternal ? 'noopener' : undefined}
                    >
                      {inner}
                    </a>
                  ) : (
                    <div className="hp-card__link">{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )
      ) : ctx.interactive ? (
        <div className="hp-shelf__empty">No items resolved yet</div>
      ) : (
        <ul className={listClassName} />
      )}
    </section>
  );
}

export function CanvasVerbCanonicalShelf({
  section,
  ctx,
}: {
  section: VerbCanonicalShelfSection;
  ctx: CanvasRenderContext;
}) {
  const variant = section.variant || 'compact-link-list';
  const density = section.density || 'comfortable';
  const meta = getCanonicalShelfMeta(section, ctx.renderOptions?.shelfDefinitions);
  const cards = resolveCanonicalShelfCards(section, ctx.renderOptions);

  if (cards.length === 0 && !ctx.interactive) {
    return null;
  }

  const shelfLower = meta.shelfKey.toLowerCase();
  const verbLower = (ctx.verbKey || 'learn').toLowerCase();
  const envProps = buildSectionEnvelopeProps(section, ctx.interactive);
  const listClassName = `verb-shelf__list hp-shelf__items hp-shelf__items--${variant}`;
  const enableCardDnd = ctx.interactive && cards.every((c) => Boolean(c.slotId));

  const commitTitleOverride = (nextValue: string) => {
    if (!ctx.onUpdateSection) return;
    ctx.onUpdateSection<VerbCanonicalShelfSection>(
      section.id,
      (sec) => {
        const nextOpt = nextValue.trim() || undefined;
        if (nextOpt === sec.titleOverride) return sec;
        return {
          ...sec,
          titleOverride: nextOpt,
        };
      },
      { coalesceKey: `inline:${section.id}:titleOverride` },
    );
  };

  return (
    <section
      className={`verb-shelf verb-shelf--${shelfLower} hp-shelf hp-shelf--${variant} hp-shelf--density-${density}`}
      {...envProps}
      data-shelf-variant={variant}
      data-shelf-density={density}
      data-personalize="shelf-rerank"
      data-verb={verbLower}
      data-shelf={shelfLower}
    >
      <div
        data-island="shelf-header-popover"
        data-shelf-key={meta.shelfKey}
        data-label={meta.label}
        data-icon-name={meta.iconName}
        data-tagline={meta.tagline}
        data-why-it-matters={meta.whyItMatters}
        className="verb-shelf__header-island hp-shelf__header"
      >
        <div className="hp-shelf__heading-group">
          <h2 className="hp-shelf__title">
            {meta.iconName && (
              <Ui5Icon name={meta.iconName} className="verb-shelf__icon hp-shelf__icon" />
            )}
            <PlainTextEditable
              as="span"
              value={meta.label}
              allowEmpty
              maxLength={80}
              ariaLabel="Canonical shelf title"
              testId={`inline-canonical-title-${section.id}`}
              interactive={ctx.interactive}
              onCommit={commitTitleOverride}
            />
          </h2>
          {meta.subtitle && <p className="hp-shelf__subtitle">{meta.subtitle}</p>}
        </div>
      </div>

      {cards.length > 0 ? (
        enableCardDnd ? (
          <InteractiveSortableCardList
            sectionId={section.id}
            variant={variant}
            listClassName={listClassName}
            slotIds={cards.map((c) => c.slotId)}
            onReorder={ctx.onReorderShelfSlots}
          >
            {cards.map((card, idx) => {
              const isFeatured = variant === 'split-feature-banner' && idx === 0;
              const entryId = card.shelfEntryId || card.slotId;
              const isCardSelected =
                ctx.interactive && Boolean(card.slotId) && ctx.selectedSlotId === card.slotId;
              const liClass = [
                'verb-shelf__item',
                'hp-shelf__item',
                'hp-card',
                isFeatured ? 'hp-card--featured' : '',
                isCardSelected ? 'hp-card--selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              const inner = renderCanonicalCardBody(card, isFeatured);
              return (
                <SortableCanonicalCardItem
                  key={card.slotId}
                  card={card}
                  entryId={entryId}
                  liClass={liClass}
                  inner={inner}
                />
              );
            })}
          </InteractiveSortableCardList>
        ) : (
          <ul className={listClassName}>
            {cards.map((card, idx) => {
              const isFeatured = variant === 'split-feature-banner' && idx === 0;
              const entryId = card.shelfEntryId || card.slotId;
              const isCardSelected =
                ctx.interactive && Boolean(card.slotId) && ctx.selectedSlotId === card.slotId;
              const liClass = [
                'verb-shelf__item',
                'hp-shelf__item',
                'hp-card',
                isFeatured ? 'hp-card--featured' : '',
                isCardSelected ? 'hp-card--selected' : '',
              ]
                .filter(Boolean)
                .join(' ');
              const inner = renderCanonicalCardBody(card, isFeatured);

              return (
                <li
                  key={card.slotId || `${entryId}-${idx}`}
                  data-island="link-explainer-popover"
                  data-slot-id={card.slotId}
                  data-entry-id={entryId}
                  data-shelf-entry-id={entryId}
                  data-title={card.title}
                  data-tagline={card.tagline}
                  data-why-it-matters={card.whyItMatters}
                  data-description={card.summary}
                  data-href={card.safeHref || ''}
                  data-is-external={card.isExternal ? 'true' : 'false'}
                  data-requires-login={card.requiresLogin ? 'true' : 'false'}
                  data-badge={card.badge || undefined}
                  className={liClass}
                >
                  {card.safeHref ? (
                    <a
                      className="hp-card__link"
                      href={card.safeHref}
                      target={card.isExternal ? '_blank' : undefined}
                      rel={card.isExternal ? 'noopener' : undefined}
                    >
                      {inner}
                    </a>
                  ) : (
                    <div className="hp-card__link">{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )
      ) : (
        <div className="hp-shelf__empty">No active canonical links in this shelf</div>
      )}
    </section>
  );
}
