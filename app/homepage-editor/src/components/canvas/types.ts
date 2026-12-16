import type {
  HomepageVerb,
  LayoutSection,
  PageSlug,
  RenderHomepageLayoutOptions,
} from '@tutorials/homepage-layout';
import type { CommitOptions } from '../../store/useEditorStore';

export type UpdateSectionFn = <T extends LayoutSection>(
  sectionId: string,
  updater: (section: T) => T,
  options?: CommitOptions,
) => void;

export interface CanvasRenderContext {
  pageSlug: PageSlug;
  verbKey: HomepageVerb | null;
  interactive: boolean;
  dark?: boolean;
  selectedSlotId?: string | null;
  onUpdateSection?: UpdateSectionFn;
  onSelectSection?: (sectionId: string) => void;
  onSelectSlot?: (sectionId: string, slotId: string) => void;
  onReorderShelfSlots?: (sectionId: string, activeSlotId: string, overSlotId: string) => void;
  renderOptions?: RenderHomepageLayoutOptions;
}

export function buildSectionEnvelopeProps(section: LayoutSection, interactive: boolean) {
  return {
    'data-section-id': section.id,
    'data-section-type': section.type,
    ...(section.personaTags?.length
      ? { 'data-persona-tags': section.personaTags.join(',') }
      : {}),
    ...(section.personaHidden?.length
      ? { 'data-persona-hidden': section.personaHidden.join(',') }
      : {}),
    ...(interactive && !section.visible ? { 'data-hidden': 'true' } : {}),
  };
}
