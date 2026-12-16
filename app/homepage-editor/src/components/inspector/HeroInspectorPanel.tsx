import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import {
  ANNOUNCEMENT_LIVE_SOURCES,
  HERO_VARIANTS,
  SOFT_HERO_HEADLINE_MAX,
  type AnnouncementLiveSource,
  type AnnouncementStripSection,
  type HeroBannerSection,
  type HeroVariant,
} from '@tutorials/homepage-layout';
import { useEditorStore } from '../../store/useEditorStore';
import {
  CampaignWindowEditor,
  CharacterCounter,
  PersonaTagsEditor,
  SafeUrlInput,
  ThemeSwatchPicker,
} from './SharedInspectorControls';

export interface HeroInspectorPanelProps {
  section: HeroBannerSection | AnnouncementStripSection;
}

export default function HeroInspectorPanel({ section }: HeroInspectorPanelProps) {
  const activePageSlug = useEditorStore((s) => s.activePageSlug);
  const updateSection = useEditorStore((s) => s.updateSection);
  const isVerbPage = activePageSlug.startsWith('verb-');

  if (section.type === 'hero-banner') {
    const updateHero = (
      updater: (sec: HeroBannerSection) => HeroBannerSection,
      coalesceKey?: string,
    ) => {
      updateSection<HeroBannerSection>(
        section.id,
        (sec) => (sec.type === 'hero-banner' ? updater(sec) : sec),
        coalesceKey ? { coalesceKey } : undefined,
      );
    };

    const visualSrc = section.heroVisual?.src ?? '';
    const visualAlt = section.heroVisual?.imageAlt ?? '';
    const missingVisualAlt = Boolean(visualSrc.trim()) && visualAlt.trim().length === 0;

    return (
      <div className="hp-inspector-group" data-testid="hero-inspector-panel">
        <div className="hp-field">
          <div className="hp-field__header">
            <span>Hero Variant</span>
          </div>
          <Select
            data-testid="select-hero-variant"
            onChange={(e) => {
              const next = e.detail.selectedOption?.dataset.val as HeroVariant | undefined;
              if (!next) return;
              updateHero((sec) => ({ ...sec, variant: next }));
            }}
          >
            {HERO_VARIANTS.map((v) => (
              <Option key={v} data-val={v} selected={section.variant === v}>
                {v}
              </Option>
            ))}
          </Select>
        </div>

        <ThemeSwatchPicker
          value={section.theme}
          onChange={(theme) => updateHero((sec) => ({ ...sec, theme }))}
        />

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Badge Text</span>
            <CharacterCounter length={(section.badgeText ?? '').length} max={32} />
          </div>
          <Input
            value={section.badgeText ?? ''}
            placeholder="e.g. FEATURED or NEW"
            data-testid="input-hero-badge"
            onInput={(e) =>
              updateHero(
                (sec) => ({ ...sec, badgeText: e.target.value || undefined }),
                `sec:${section.id}:badgeText`,
              )
            }
          />
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Headline</span>
            <CharacterCounter
              length={section.headline.length}
              max={90}
              softMax={SOFT_HERO_HEADLINE_MAX}
              testId="hero-headline-counter"
            />
          </div>
          <Input
            value={section.headline}
            data-testid="input-hero-headline"
            onInput={(e) =>
              updateHero(
                (sec) => ({ ...sec, headline: e.target.value }),
                `sec:${section.id}:headline`,
              )
            }
          />
          {section.headline.length > SOFT_HERO_HEADLINE_MAX && section.headline.length <= 90 && (
            <span className="hp-field__warn" data-testid="hero-headline-soft-warn">
              Exceeds {SOFT_HERO_HEADLINE_MAX} chars; may wrap heavily on 375px Mobile.
            </span>
          )}
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Subtitle</span>
            <CharacterCounter length={(section.subtitle ?? '').length} max={220} />
          </div>
          <TextArea
            rows={3}
            value={section.subtitle ?? ''}
            data-testid="input-hero-subtitle"
            onInput={(e) =>
              updateHero(
                (sec) => ({ ...sec, subtitle: e.target.value || undefined }),
                `sec:${section.id}:subtitle`,
              )
            }
          />
        </div>

        {isVerbPage && (
          <label className="hp-switch-row">
            <span>Show Verb &quot;Why it matters&quot; popover</span>
            <Switch
              checked={Boolean(section.showVerbWhyItMatters)}
              data-testid="switch-hero-why-it-matters"
              onChange={(e) =>
                updateHero((sec) => ({
                  ...sec,
                  showVerbWhyItMatters: Boolean(e.target.checked),
                }))
              }
            />
          </label>
        )}

        <fieldset className="hp-fieldset">
          <legend className="hp-fieldset__legend">Primary CTA</legend>
          <div className="hp-field">
            <div className="hp-field__header">
              <span>Label</span>
              <div className="hp-field__header-actions">
                <CharacterCounter length={(section.primaryCta?.label ?? '').length} max={32} />
                {section.primaryCta && (
                  <Button
                    design="Transparent"
                    data-testid="btn-clear-primary-cta"
                    onClick={() => updateHero((sec) => ({ ...sec, primaryCta: undefined }))}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
            <Input
              value={section.primaryCta?.label ?? ''}
              placeholder="e.g. Explore Tutorials"
              data-testid="input-hero-primary-cta-label"
              onInput={(e) => {
                const label = e.target.value;
                updateHero(
                  (sec) => {
                    if (!label && !sec.primaryCta?.href) {
                      return { ...sec, primaryCta: undefined };
                    }
                    return {
                      ...sec,
                      primaryCta: {
                        label,
                        href: sec.primaryCta?.href ?? '/tutorial-navigator/',
                      },
                    };
                  },
                  `sec:${section.id}:primaryCta.label`,
                );
              }}
            />
          </div>
          <SafeUrlInput
            label="Destination URL"
            value={section.primaryCta?.href ?? ''}
            testId="input-hero-primary-cta-href"
            onChange={(href) =>
              updateHero(
                (sec) => {
                  if (!href && !sec.primaryCta?.label) {
                    return { ...sec, primaryCta: undefined };
                  }
                  return {
                    ...sec,
                    primaryCta: {
                      label: sec.primaryCta?.label ?? 'Learn more',
                      href,
                    },
                  };
                },
                `sec:${section.id}:primaryCta.href`,
              )
            }
          />
        </fieldset>

        <fieldset className="hp-fieldset">
          <legend className="hp-fieldset__legend">Secondary CTA (Optional)</legend>
          <div className="hp-field">
            <div className="hp-field__header">
              <span>Label</span>
              <div className="hp-field__header-actions">
                <CharacterCounter length={(section.secondaryCta?.label ?? '').length} max={32} />
                {section.secondaryCta && (
                  <Button
                    design="Transparent"
                    data-testid="btn-clear-secondary-cta"
                    onClick={() => updateHero((sec) => ({ ...sec, secondaryCta: undefined }))}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
            <Input
              value={section.secondaryCta?.label ?? ''}
              placeholder="e.g. Read Documentation"
              data-testid="input-hero-secondary-cta-label"
              onInput={(e) => {
                const label = e.target.value;
                updateHero(
                  (sec) => {
                    if (!label && !sec.secondaryCta?.href) {
                      return { ...sec, secondaryCta: undefined };
                    }
                    return {
                      ...sec,
                      secondaryCta: {
                        label,
                        href: sec.secondaryCta?.href ?? '/browse/',
                      },
                    };
                  },
                  `sec:${section.id}:secondaryCta.label`,
                );
              }}
            />
          </div>
          <SafeUrlInput
            label="Destination URL"
            value={section.secondaryCta?.href ?? ''}
            testId="input-hero-secondary-cta-href"
            onChange={(href) =>
              updateHero(
                (sec) => {
                  if (!href && !sec.secondaryCta?.label) {
                    return { ...sec, secondaryCta: undefined };
                  }
                  return {
                    ...sec,
                    secondaryCta: {
                      label: sec.secondaryCta?.label ?? 'Explore',
                      href,
                    },
                  };
                },
                `sec:${section.id}:secondaryCta.href`,
              )
            }
          />
        </fieldset>

        <fieldset className="hp-fieldset">
          <legend className="hp-fieldset__legend">Hero Visual (Optional)</legend>
          <SafeUrlInput
            label="Image URL (src)"
            value={visualSrc}
            placeholder="/images/hero-campaign.png or https://..."
            testId="input-hero-visual-src"
            onChange={(src) =>
              updateHero(
                (sec) => {
                  if (!src.trim() && !(sec.heroVisual?.imageAlt ?? '').trim()) {
                    return { ...sec, heroVisual: undefined };
                  }
                  return {
                    ...sec,
                    heroVisual: {
                      src,
                      imageAlt: sec.heroVisual?.imageAlt ?? '',
                    },
                  };
                },
                `sec:${section.id}:heroVisual.src`,
              )
            }
          />

          <div className="hp-field">
            <div className="hp-field__header">
              <span>Image Alt Text (WCAG Mandatory)</span>
              <div className="hp-field__header-actions">
                <CharacterCounter length={visualAlt.length} max={160} />
                {section.heroVisual && (
                  <Button
                    design="Transparent"
                    data-testid="btn-clear-hero-visual"
                    onClick={() => updateHero((sec) => ({ ...sec, heroVisual: undefined }))}
                  >
                    Remove
                  </Button>
                )}
              </div>
            </div>
            <Input
              value={visualAlt}
              placeholder="Describe the hero visual for screen readers"
              valueState={missingVisualAlt ? 'Negative' : 'None'}
              data-testid="input-hero-visual-alt"
              onInput={(e) => {
                const imageAlt = e.target.value;
                updateHero(
                  (sec) => {
                    if (!imageAlt.trim() && !(sec.heroVisual?.src ?? '').trim()) {
                      return { ...sec, heroVisual: undefined };
                    }
                    return {
                      ...sec,
                      heroVisual: {
                        src: sec.heroVisual?.src ?? '',
                        imageAlt,
                      },
                    };
                  },
                  `sec:${section.id}:heroVisual.imageAlt`,
                );
              }}
            />
            {missingVisualAlt && (
              <span className="hp-field__error" data-testid="hero-visual-alt-warning">
                WCAG accessibility error: imageAlt is required whenever a Hero Visual URL is set.
              </span>
            )}
          </div>
        </fieldset>

        <PersonaTagsEditor
          personaTags={section.personaTags}
          personaHidden={section.personaHidden}
          onChange={({ personaTags, personaHidden }) =>
            updateHero((sec) => ({ ...sec, personaTags, personaHidden }))
          }
        />

        <CampaignWindowEditor
          campaignWindow={section.campaignWindow}
          onChange={(campaignWindow) => updateHero((sec) => ({ ...sec, campaignWindow }))}
        />
      </div>
    );
  }

  // announcement-strip
  const updateAnnouncement = (
    updater: (sec: AnnouncementStripSection) => AnnouncementStripSection,
    coalesceKey?: string,
  ) => {
    updateSection<AnnouncementStripSection>(
      section.id,
      (sec) => (sec.type === 'announcement-strip' ? updater(sec) : sec),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  return (
    <div className="hp-inspector-group" data-testid="announcement-inspector-panel">
      <ThemeSwatchPicker
        value={section.theme}
        onChange={(theme) => updateAnnouncement((sec) => ({ ...sec, theme }))}
      />

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Badge Text</span>
          <CharacterCounter length={(section.badgeText ?? '').length} max={24} />
        </div>
        <Input
          value={section.badgeText ?? ''}
          placeholder="e.g. LIVE or NEW"
          data-testid="input-announcement-badge"
          onInput={(e) =>
            updateAnnouncement(
              (sec) => ({ ...sec, badgeText: e.target.value || undefined }),
              `sec:${section.id}:badgeText`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Announcement Message</span>
          <CharacterCounter length={section.message.length} max={160} />
        </div>
        <TextArea
          rows={3}
          value={section.message}
          data-testid="input-announcement-message"
          onInput={(e) =>
            updateAnnouncement(
              (sec) => ({ ...sec, message: e.target.value }),
              `sec:${section.id}:message`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>CTA Label</span>
          <CharacterCounter length={(section.ctaLabel ?? '').length} max={32} />
        </div>
        <Input
          value={section.ctaLabel ?? ''}
          placeholder="e.g. Register now"
          data-testid="input-announcement-cta-label"
          onInput={(e) =>
            updateAnnouncement(
              (sec) => ({ ...sec, ctaLabel: e.target.value || undefined }),
              `sec:${section.id}:ctaLabel`,
            )
          }
        />
      </div>

      <SafeUrlInput
        label="CTA Destination URL"
        value={section.ctaHref ?? ''}
        testId="input-announcement-cta-href"
        onChange={(val) =>
          updateAnnouncement(
            (sec) => ({ ...sec, ctaHref: val || undefined }),
            `sec:${section.id}:ctaHref`,
          )
        }
      />

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Live Status Source</span>
        </div>
        <Select
          data-testid="select-announcement-source"
          onChange={(e) => {
            const next = e.detail.selectedOption?.dataset.val as AnnouncementLiveSource | undefined;
            if (!next) return;
            updateAnnouncement((sec) => ({ ...sec, liveStatusSource: next }));
          }}
        >
          {ANNOUNCEMENT_LIVE_SOURCES.map((src) => (
            <Option key={src} data-val={src} selected={section.liveStatusSource === src}>
              {src}
            </Option>
          ))}
        </Select>
      </div>

      <label className="hp-switch-row">
        <span>Dismissible by visitor</span>
        <Switch
          checked={section.dismissible}
          data-testid="switch-announcement-dismissible"
          onChange={(e) =>
            updateAnnouncement((sec) => ({ ...sec, dismissible: Boolean(e.target.checked) }))
          }
        />
      </label>

      <PersonaTagsEditor
        personaTags={section.personaTags}
        personaHidden={section.personaHidden}
        onChange={({ personaTags, personaHidden }) =>
          updateAnnouncement((sec) => ({ ...sec, personaTags, personaHidden }))
        }
      />

      <CampaignWindowEditor
        campaignWindow={section.campaignWindow}
        onChange={(campaignWindow) => updateAnnouncement((sec) => ({ ...sec, campaignWindow }))}
      />
    </div>
  );
}
