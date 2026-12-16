import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import resetIcon from '@ui5/webcomponents-icons/dist/reset.js';
import {
  CARD_BADGES,
  SOFT_CARD_TITLE_MAX,
  type CanonicalShelfSlot,
  type CardBadge,
  type CardOverride,
  type HomepageLinkStatus,
  type PinnedCardSlot,
} from '@tutorials/homepage-layout';
import { useEditorStore, type PinnedSlotTarget } from '../../store/useEditorStore';
import { CharacterCounter, SafeUrlInput } from './SharedInspectorControls';

export type CardOverridePanelProps =
  | {
      mode: 'pinned';
      sectionId: string;
      slot: PinnedCardSlot;
      target?: PinnedSlotTarget;
    }
  | {
      mode: 'canonical';
      sectionId: string;
      slot: CanonicalShelfSlot;
    };

const LINK_STATUS_OVERRIDE_OPTIONS: Array<{ val: string; label: string }> = [
  { val: 'AUTO', label: 'Auto (use checker status)' },
  { val: 'OK', label: 'OK (force healthy)' },
  { val: 'BROKEN', label: 'BROKEN (block & hide)' },
  { val: 'SLOW', label: 'SLOW (advisory warning)' },
];

export default function CardOverridePanel(props: CardOverridePanelProps) {
  const updatePinnedSlot = useEditorStore((s) => s.updatePinnedSlot);
  const resetPinnedSlotOverride = useEditorStore((s) => s.resetPinnedSlotOverride);
  const updateCanonicalSlot = useEditorStore((s) => s.updateCanonicalSlot);
  const resetCanonicalSlotOverride = useEditorStore((s) => s.resetCanonicalSlotOverride);

  const overrides = props.slot.overrides ?? {};
  const hasAnyOverride = Object.keys(overrides).length > 0;

  const setOverrideField = <K extends keyof CardOverride>(
    field: K,
    value: CardOverride[K] | undefined,
    coalesceKey?: string,
  ) => {
    const apply = (prev: CardOverride): CardOverride | null => {
      const hadField = Object.prototype.hasOwnProperty.call(prev, field);
      if (value === undefined) {
        if (!hadField) return null;
        const next: CardOverride = { ...prev };
        delete next[field];
        return next;
      }
      if (hadField && prev[field] === value) {
        return null;
      }
      return { ...prev, [field]: value };
    };

    if (props.mode === 'pinned') {
      updatePinnedSlot(
        props.sectionId,
        props.slot.slotId,
        (slot) => {
          const nextOverrides = apply(slot.overrides ?? {});
          return nextOverrides ? { ...slot, overrides: nextOverrides } : slot;
        },
        coalesceKey ? { coalesceKey } : undefined,
        props.target ?? 'manual',
      );
    } else {
      updateCanonicalSlot(
        props.sectionId,
        props.slot.slotId,
        (slot) => {
          const nextOverrides = apply(slot.overrides ?? {});
          return nextOverrides ? { ...slot, overrides: nextOverrides } : slot;
        },
        coalesceKey ? { coalesceKey } : undefined,
      );
    }
  };

  const resetField = (field: keyof CardOverride | 'all') => {
    if (props.mode === 'pinned') {
      resetPinnedSlotOverride(props.sectionId, props.slot.slotId, field, props.target ?? 'manual');
    } else {
      resetCanonicalSlotOverride(props.sectionId, props.slot.slotId, field);
    }
  };

  const hasField = (field: keyof CardOverride) =>
    Object.prototype.hasOwnProperty.call(overrides, field);

  const titleOverride = overrides.titleOverride ?? '';
  const summaryOverride = overrides.summaryOverride ?? '';
  const thumbnailOverride = overrides.thumbnailOverride ?? '';
  const imageAlt = overrides.imageAlt ?? '';
  const ctaLabelOverride = overrides.ctaLabelOverride ?? '';
  const missingAltForThumb = Boolean(thumbnailOverride.trim()) && imageAlt.trim().length === 0;

  const badgeSelectVal =
    overrides.badgeOverride === undefined
      ? '__CANONICAL__'
      : overrides.badgeOverride === null
        ? '__NONE__'
        : overrides.badgeOverride;

  return (
    <div className="hp-inspector-group" data-testid="card-override-panel">
      <div className="hp-override-banner">
        <div>
          <strong className="hp-override-banner__title">
            {props.mode === 'pinned' ? props.slot.refSlugOrId : props.slot.title}
          </strong>
          <div className="hp-override-banner__meta">
            <Tag colorScheme="6">
              {props.mode === 'pinned' ? props.slot.kind : 'canonical link'}
            </Tag>
            <span>Non-destructive Storyblok overlay</span>
          </div>
        </div>
        <Button
          icon={resetIcon}
          design="Transparent"
          disabled={!hasAnyOverride}
          data-testid="btn-reset-all-overrides"
          onClick={() => resetField('all')}
        >
          Reset All Overrides
        </Button>
      </div>

      {props.mode === 'canonical' ? (
        <fieldset className="hp-fieldset" data-testid="canonical-base-fields">
          <legend className="hp-fieldset__legend">Canonical Shelf Entry (Synced on Publish)</legend>

          <div className="hp-field">
            <div className="hp-field__header">
              <span>Canonical Title</span>
              <CharacterCounter length={props.slot.title.length} max={120} />
            </div>
            <Input
              value={props.slot.title}
              data-testid="input-canonical-slot-title"
              onInput={(e) =>
                updateCanonicalSlot(
                  props.sectionId,
                  props.slot.slotId,
                  (slot) => (slot.title === e.target.value ? slot : { ...slot, title: e.target.value }),
                  { coalesceKey: `slot:${props.slot.slotId}:title` },
                )
              }
            />
          </div>

          <SafeUrlInput
            label="Canonical URL"
            value={props.slot.url}
            testId="input-canonical-slot-url"
            onChange={(url) =>
              updateCanonicalSlot(
                props.sectionId,
                props.slot.slotId,
                (slot) =>
                  slot.url === url ? slot : { ...slot, url, isExternal: url.startsWith('https://') },
                { coalesceKey: `slot:${props.slot.slotId}:url` },
              )
            }
          />

          <div className="hp-field">
            <div className="hp-field__header">
              <span>Canonical Description</span>
              <CharacterCounter length={(props.slot.description ?? '').length} max={280} />
            </div>
            <TextArea
              rows={2}
              value={props.slot.description ?? ''}
              data-testid="input-canonical-slot-desc"
              onInput={(e) => {
                const nextDesc = e.target.value || undefined;
                updateCanonicalSlot(
                  props.sectionId,
                  props.slot.slotId,
                  (slot) => (slot.description === nextDesc ? slot : { ...slot, description: nextDesc }),
                  { coalesceKey: `slot:${props.slot.slotId}:desc` },
                );
              }}
            />
          </div>

          <div className="hp-field">
            <div className="hp-field__header">
              <span>Link Status Override (Checker: {props.slot.linkStatus})</span>
            </div>
            <Select
              data-testid="select-canonical-slot-status-override"
              onChange={(e) => {
                const raw = e.detail.selectedOption?.dataset.val;
                if (!raw) return;
                const nextOverride: HomepageLinkStatus | null =
                  raw === 'AUTO' ? null : (raw as HomepageLinkStatus);
                updateCanonicalSlot(props.sectionId, props.slot.slotId, (slot) =>
                  (slot.linkStatusOverride ?? null) === nextOverride
                    ? slot
                    : { ...slot, linkStatusOverride: nextOverride },
                );
              }}
            >
              {LINK_STATUS_OVERRIDE_OPTIONS.map((opt) => (
                <Option
                  key={opt.val}
                  data-val={opt.val}
                  selected={(props.slot.linkStatusOverride ?? 'AUTO') === opt.val}
                >
                  {opt.label}
                </Option>
              ))}
            </Select>
          </div>

          <label className="hp-switch-row">
            <span>Active in shelf</span>
            <Switch
              checked={props.slot.isActive}
              data-testid="switch-canonical-slot-active"
              onChange={(e) => {
                const nextActive = Boolean(e.target.checked);
                updateCanonicalSlot(props.sectionId, props.slot.slotId, (slot) =>
                  slot.isActive === nextActive ? slot : { ...slot, isActive: nextActive },
                );
              }}
            />
          </label>

          <label className="hp-switch-row">
            <span>Requires sign-in (lock badge)</span>
            <Switch
              checked={props.slot.requiresLogin}
              data-testid="switch-override-requires-login"
              onChange={(e) => {
                const nextLogin = Boolean(e.target.checked);
                updateCanonicalSlot(props.sectionId, props.slot.slotId, (slot) =>
                  slot.requiresLogin === nextLogin ? slot : { ...slot, requiresLogin: nextLogin },
                );
              }}
            />
          </label>
        </fieldset>
      ) : (
        <fieldset className="hp-fieldset" data-testid="pinned-slot-fields">
          <legend className="hp-fieldset__legend">Pinned Slot Settings</legend>
          <SafeUrlInput
            label="Custom URL Override (Optional)"
            value={props.slot.customUrl ?? ''}
            placeholder="Leave empty to use canonical entity URL"
            testId="input-override-custom-url"
            onChange={(val) => {
              const nextUrl = val || undefined;
              updatePinnedSlot(
                props.sectionId,
                props.slot.slotId,
                (slot) => (slot.customUrl === nextUrl ? slot : { ...slot, customUrl: nextUrl }),
                { coalesceKey: `slot:${props.slot.slotId}:customUrl` },
                props.target ?? 'manual',
              );
            }}
          />
          <label className="hp-switch-row">
            <span>Requires sign-in (lock badge)</span>
            <Switch
              checked={props.slot.requiresLogin}
              data-testid="switch-override-requires-login"
              onChange={(e) => {
                const nextLogin = Boolean(e.target.checked);
                updatePinnedSlot(
                  props.sectionId,
                  props.slot.slotId,
                  (slot) =>
                    slot.requiresLogin === nextLogin ? slot : { ...slot, requiresLogin: nextLogin },
                  undefined,
                  props.target ?? 'manual',
                );
              }}
            />
          </label>
        </fieldset>
      )}

      <fieldset className="hp-fieldset" data-testid="card-override-fields">
        <legend className="hp-fieldset__legend">Card-Level Overrides</legend>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Title Override</span>
            <div className="hp-field__header-actions">
              <CharacterCounter
                length={titleOverride.length}
                max={120}
                softMax={SOFT_CARD_TITLE_MAX}
                testId="override-title-counter"
              />
              {hasField('titleOverride') && (
                <Button
                  design="Transparent"
                  data-testid="btn-reset-override-titleOverride"
                  onClick={() => resetField('titleOverride')}
                >
                  Reset to Canonical
                </Button>
              )}
            </div>
          </div>
          <Input
            value={titleOverride}
            placeholder="Inherit canonical title"
            data-testid="input-override-title"
            onInput={(e) =>
              setOverrideField(
                'titleOverride',
                e.target.value || undefined,
                `slot:${props.slot.slotId}:titleOverride`,
              )
            }
          />
          {titleOverride.length > SOFT_CARD_TITLE_MAX && titleOverride.length <= 120 && (
            <span className="hp-field__warn" data-testid="override-title-soft-warn">
              Exceeds {SOFT_CARD_TITLE_MAX} chars; may truncate on 375px Mobile.
            </span>
          )}
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Summary Override</span>
            <div className="hp-field__header-actions">
              <CharacterCounter length={summaryOverride.length} max={240} />
              {hasField('summaryOverride') && (
                <Button
                  design="Transparent"
                  data-testid="btn-reset-override-summaryOverride"
                  onClick={() => resetField('summaryOverride')}
                >
                  Reset to Canonical
                </Button>
              )}
            </div>
          </div>
          <TextArea
            rows={3}
            value={summaryOverride}
            placeholder="Inherit canonical summary"
            data-testid="input-override-summary"
            onInput={(e) =>
              setOverrideField(
                'summaryOverride',
                e.target.value || undefined,
                `slot:${props.slot.slotId}:summaryOverride`,
              )
            }
          />
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Badge Override</span>
            {hasField('badgeOverride') && (
              <Button
                design="Transparent"
                data-testid="btn-reset-override-badgeOverride"
                onClick={() => resetField('badgeOverride')}
              >
                Reset to Canonical
              </Button>
            )}
          </div>
          <Select
            data-testid="select-override-badge"
            onChange={(e) => {
              const raw = e.detail.selectedOption?.dataset.val;
              if (!raw) return;
              if (raw === '__CANONICAL__') {
                resetField('badgeOverride');
              } else if (raw === '__NONE__') {
                setOverrideField('badgeOverride', null);
              } else {
                setOverrideField('badgeOverride', raw as CardBadge);
              }
            }}
          >
            <Option data-val="__CANONICAL__" selected={badgeSelectVal === '__CANONICAL__'}>
              Inherit Canonical Badge
            </Option>
            <Option data-val="__NONE__" selected={badgeSelectVal === '__NONE__'}>
              None (Hide Badge)
            </Option>
            {CARD_BADGES.map((badge) => (
              <Option key={badge} data-val={badge} selected={badgeSelectVal === badge}>
                {badge}
              </Option>
            ))}
          </Select>
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Thumbnail URL Override</span>
            {hasField('thumbnailOverride') && (
              <Button
                design="Transparent"
                data-testid="btn-reset-override-thumbnailOverride"
                onClick={() => resetField('thumbnailOverride')}
              >
                Reset to Canonical
              </Button>
            )}
          </div>
          <SafeUrlInput
            label="Thumbnail src"
            value={thumbnailOverride}
            placeholder="/images/card-thumb.png or https://..."
            testId="input-override-thumbnail"
            onChange={(val) =>
              setOverrideField(
                'thumbnailOverride',
                val || undefined,
                `slot:${props.slot.slotId}:thumbnailOverride`,
              )
            }
          />
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Image Alt Text {thumbnailOverride.trim() ? '(Required)' : '(Optional)'}</span>
            <div className="hp-field__header-actions">
              <CharacterCounter length={imageAlt.length} max={160} />
              {hasField('imageAlt') && (
                <Button
                  design="Transparent"
                  data-testid="btn-reset-override-imageAlt"
                  onClick={() => resetField('imageAlt')}
                >
                  Reset to Canonical
                </Button>
              )}
            </div>
          </div>
          <Input
            value={imageAlt}
            placeholder="Describe thumbnail image for accessibility"
            valueState={missingAltForThumb ? 'Negative' : 'None'}
            data-testid="input-override-image-alt"
            onInput={(e) =>
              setOverrideField(
                'imageAlt',
                e.target.value || undefined,
                `slot:${props.slot.slotId}:imageAlt`,
              )
            }
          />
          {missingAltForThumb && (
            <span className="hp-field__error" data-testid="override-alt-error">
              WCAG error: imageAlt is required whenever thumbnailOverride is set.
            </span>
          )}
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>CTA Label Override</span>
            <div className="hp-field__header-actions">
              <CharacterCounter length={ctaLabelOverride.length} max={32} />
              {hasField('ctaLabelOverride') && (
                <Button
                  design="Transparent"
                  data-testid="btn-reset-override-ctaLabelOverride"
                  onClick={() => resetField('ctaLabelOverride')}
                >
                  Reset to Canonical
                </Button>
              )}
            </div>
          </div>
          <Input
            value={ctaLabelOverride}
            placeholder="e.g. Start Lab"
            data-testid="input-override-cta-label"
            onInput={(e) =>
              setOverrideField(
                'ctaLabelOverride',
                e.target.value || undefined,
                `slot:${props.slot.slotId}:ctaLabelOverride`,
              )
            }
          />
        </div>
      </fieldset>
    </div>
  );
}
