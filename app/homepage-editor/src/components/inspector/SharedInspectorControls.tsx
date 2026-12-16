import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import {
  HERO_PALETTE_LIST,
  isSafeHref,
  isValidIsoDatetime,
  PROFILE_VOCAB,
  type CampaignWindow,
  type HeroThemeToken,
} from '@tutorials/homepage-layout';

export function CharacterCounter({
  length,
  max,
  softMax,
  testId,
}: {
  length: number;
  max: number;
  softMax?: number;
  testId?: string;
}) {
  const cls = [
    'hp-field__counter',
    length > max
      ? 'hp-field__counter--error'
      : softMax !== undefined && length > softMax
        ? 'hp-field__counter--warn'
        : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span className={cls} data-testid={testId}>
      {length}/{max}
    </span>
  );
}

/**
 * Approved SAP Horizon / SAP Blue / Joule Purple-Pink swatch picker.
 * Deliberately exposes NO freeform hex / `<input type="color">` picker.
 */
export function ThemeSwatchPicker({
  value,
  onChange,
  label = 'Approved SAP / Joule Theme',
  testId = 'hero-theme-swatches',
}: {
  value: HeroThemeToken;
  onChange: (token: HeroThemeToken) => void;
  label?: string;
  testId?: string;
}) {
  return (
    <div className="hp-field">
      <div className="hp-field__header">
        <span>{label}</span>
      </div>
      <div className="hp-swatch-grid" data-testid={testId}>
        {HERO_PALETTE_LIST.map((pal) => (
          <button
            key={pal.token}
            type="button"
            className={[
              'hp-swatch-btn',
              value === pal.token ? 'hp-swatch-btn--active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={value === pal.token}
            data-testid={`swatch-${pal.token}`}
            onClick={() => onChange(pal.token)}
          >
            <span className="hp-swatch-preview" style={{ background: pal.swatchCss }} />
            <span className="hp-swatch-label">{pal.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function SafeUrlInput({
  label,
  value,
  placeholder = '/tutorial-navigator/ or https://...',
  testId,
  errorTestId,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  testId: string;
  errorTestId?: string;
  onChange: (next: string) => void;
}) {
  const trimmed = value.trim();
  const isInvalid = trimmed.length > 0 && !isSafeHref(trimmed);

  return (
    <div className="hp-field">
      <div className="hp-field__header">
        <span>{label}</span>
        {trimmed.length > 0 && (
          <span
            className={
              isInvalid ? 'hp-field__counter hp-field__counter--error' : 'hp-field__counter'
            }
          >
            {isInvalid ? 'Invalid URL' : trimmed.startsWith('/') ? 'Internal' : 'External HTTPS'}
          </span>
        )}
      </div>
      <Input
        value={value}
        placeholder={placeholder}
        valueState={isInvalid ? 'Negative' : 'None'}
        data-testid={testId}
        onInput={(e) => onChange(e.target.value)}
      />
      {isInvalid && (
        <span className="hp-field__error" data-testid={errorTestId ?? `${testId}-error`}>
          URL must start with &quot;/&quot; (internal path) or &quot;https://&quot;.
        </span>
      )}
    </div>
  );
}

function toggleTag(list: string[], tag: string): string[] {
  return list.includes(tag) ? list.filter((t) => t !== tag) : [...list, tag];
}

export function PersonaTagsEditor({
  personaTags,
  personaHidden,
  onChange,
}: {
  personaTags: string[];
  personaHidden: string[];
  onChange: (next: { personaTags: string[]; personaHidden: string[] }) => void;
}) {
  const groups = Object.entries(PROFILE_VOCAB) as Array<[string, readonly string[]]>;

  return (
    <fieldset className="hp-fieldset" data-testid="persona-tags-editor">
      <legend className="hp-fieldset__legend">Persona Targeting (PROFILE_VOCAB)</legend>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Boost for Personas</span>
          <span className="hp-field__counter">{personaTags.length} selected</span>
        </div>
        <div className="hp-chip-group" data-testid="persona-boost-chips">
          {groups.flatMap(([field, values]) =>
            values.map((val) => {
              const tag = `${field}:${val}`;
              const active = personaTags.includes(tag);
              return (
                <button
                  key={`boost-${tag}`}
                  type="button"
                  className={['hp-chip', active ? 'hp-chip--active' : ''].filter(Boolean).join(' ')}
                  aria-pressed={active}
                  data-testid={`persona-boost-${tag}`}
                  onClick={() =>
                    onChange({
                      personaTags: toggleTag(personaTags, tag),
                      personaHidden: active
                        ? personaHidden
                        : personaHidden.filter((t) => t !== tag),
                    })
                  }
                >
                  {tag}
                </button>
              );
            }),
          )}
        </div>
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Hide from Personas</span>
          <span className="hp-field__counter">{personaHidden.length} selected</span>
        </div>
        <div className="hp-chip-group" data-testid="persona-hide-chips">
          {groups.flatMap(([field, values]) =>
            values.map((val) => {
              const tag = `${field}:${val}`;
              const active = personaHidden.includes(tag);
              return (
                <button
                  key={`hide-${tag}`}
                  type="button"
                  className={[
                    'hp-chip',
                    active ? 'hp-chip--danger' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-pressed={active}
                  data-testid={`persona-hide-${tag}`}
                  onClick={() =>
                    onChange({
                      personaTags: active ? personaTags : personaTags.filter((t) => t !== tag),
                      personaHidden: toggleTag(personaHidden, tag),
                    })
                  }
                >
                  {tag}
                </button>
              );
            }),
          )}
        </div>
      </div>
    </fieldset>
  );
}

function normalizeIsoInput(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  // Convert HTML datetime-local shorthand (YYYY-MM-DDTHH:mm) to UTC ISO-8601
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00Z`;
  }
  return trimmed;
}

export function CampaignWindowEditor({
  campaignWindow,
  onChange,
}: {
  campaignWindow?: CampaignWindow;
  onChange: (next: CampaignWindow | undefined) => void;
}) {
  const startsAt = campaignWindow?.startsAt ?? '';
  const endsAt = campaignWindow?.endsAt ?? '';
  const startsInvalid = Boolean(startsAt) && !isValidIsoDatetime(startsAt);
  const endsInvalid = Boolean(endsAt) && !isValidIsoDatetime(endsAt);
  const windowReversed =
    Boolean(startsAt) &&
    Boolean(endsAt) &&
    !startsInvalid &&
    !endsInvalid &&
    Date.parse(endsAt) <= Date.parse(startsAt);

  const updateWindow = (patch: Partial<CampaignWindow>) => {
    const merged: CampaignWindow = {
      ...(campaignWindow ?? {}),
      ...patch,
    };
    if (!merged.startsAt) delete merged.startsAt;
    if (!merged.endsAt) delete merged.endsAt;
    onChange(merged.startsAt || merged.endsAt ? merged : undefined);
  };

  return (
    <fieldset className="hp-fieldset" data-testid="campaign-window-editor">
      <legend className="hp-fieldset__legend">Campaign Schedule Window (ISO-8601)</legend>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Starts At</span>
          {(startsAt || endsAt) && (
            <Button
              design="Transparent"
              data-testid="btn-clear-campaign-window"
              onClick={() => onChange(undefined)}
            >
              Clear
            </Button>
          )}
        </div>
        <Input
          value={startsAt}
          placeholder="2026-12-20T09:00:00Z"
          valueState={startsInvalid ? 'Negative' : 'None'}
          data-testid="input-campaign-starts-at"
          onInput={(e) => updateWindow({ startsAt: normalizeIsoInput(e.target.value) })}
        />
        {startsInvalid && (
          <span className="hp-field__error" data-testid="campaign-starts-error">
            Enter a valid ISO-8601 timestamp (e.g. 2026-12-20T09:00:00Z).
          </span>
        )}
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Ends At</span>
        </div>
        <Input
          value={endsAt}
          placeholder="2026-12-31T23:59:59Z"
          valueState={endsInvalid || windowReversed ? 'Negative' : 'None'}
          data-testid="input-campaign-ends-at"
          onInput={(e) => updateWindow({ endsAt: normalizeIsoInput(e.target.value) })}
        />
        {endsInvalid && (
          <span className="hp-field__error" data-testid="campaign-ends-error">
            Enter a valid ISO-8601 timestamp (e.g. 2026-12-31T23:59:59Z).
          </span>
        )}
        {windowReversed && (
          <span className="hp-field__error" data-testid="campaign-order-error">
            End timestamp must be strictly after Start timestamp.
          </span>
        )}
      </div>
    </fieldset>
  );
}
