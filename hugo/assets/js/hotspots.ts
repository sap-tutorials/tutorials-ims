interface HotspotGroupHandle {
  wrap: HTMLElement;
  list: HTMLOListElement;
  clearAll: () => void;
  hasActive: () => boolean;
}

const activeGroups = new Map<HTMLElement, HotspotGroupHandle>();
let docListenersBound = false;
let nextGroupId = 0;

function pruneDisconnectedGroups(): void {
  for (const [wrap] of activeGroups) {
    if (!wrap.isConnected) {
      activeGroups.delete(wrap);
    }
  }
}

function ensureDocListeners(): void {
  if (docListenersBound || typeof document === 'undefined') return;
  docListenersBound = true;

  document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    pruneDisconnectedGroups();
    activeGroups.forEach((g) => g.clearAll());
  });

  document.addEventListener('click', (e: MouseEvent) => {
    pruneDisconnectedGroups();
    const target = e.target as Node | null;
    activeGroups.forEach((g) => {
      if (!g.hasActive()) return;
      if (target && (g.wrap.contains(target) || g.list.contains(target))) return;
      g.clearAll();
    });
  });
}

function findHotspotList(wrap: HTMLElement): HTMLOListElement | null {
  let container: Element | null = wrap;
  while (container) {
    let sibling: Element | null = container.nextElementSibling;
    while (
      sibling &&
      (sibling.tagName === 'FIGCAPTION' ||
        (sibling.tagName === 'P' && !(sibling.textContent ?? '').trim()))
    ) {
      sibling = sibling.nextElementSibling;
    }
    if (sibling && sibling.tagName === 'OL') {
      return sibling as HTMLOListElement;
    }
    const parent = container.parentElement;
    if (parent && (parent.tagName === 'FIGURE' || parent.tagName === 'P')) {
      container = parent;
    } else {
      break;
    }
  }
  return null;
}

function positionPopover(popover: HTMLElement, marker: HTMLElement, wrap: HTMLElement): void {
  const rawLeft = parseFloat(marker.style.left);
  const rawTop = parseFloat(marker.style.top);
  const leftPct = Number.isFinite(rawLeft) ? rawLeft : 50;
  const topPct = Number.isFinite(rawTop) ? rawTop : 50;

  popover.classList.remove(
    'tut-hotspot-popover--above',
    'tut-hotspot-popover--start',
    'tut-hotspot-popover--end',
    'tut-hotspot-popover--px',
  );

  const wrapW = wrap.clientWidth;
  const wrapH = wrap.clientHeight;
  const popW = popover.offsetWidth;
  const popH = popover.offsetHeight;

  if (wrapW > 0 && wrapH > 0 && popW > 0 && popH > 0) {
    const pad = 8;
    const gap = 18;
    const mx = (leftPct / 100) * wrapW;
    const my = (topPct / 100) * wrapH;

    const leftPx = Math.round(
      Math.min(Math.max(pad, mx - popW / 2), Math.max(pad, wrapW - popW - pad)),
    );
    const belowTop = my + gap;
    const aboveTop = my - gap - popH;
    const rawTopPx = belowTop + popH > wrapH - pad && aboveTop >= pad ? aboveTop : belowTop;
    const topPx = Math.round(
      Math.min(Math.max(pad, rawTopPx), Math.max(pad, wrapH - popH - pad)),
    );

    popover.classList.add('tut-hotspot-popover--px');
    popover.style.left = `${leftPx}px`;
    popover.style.top = `${topPx}px`;
    popover.style.right = 'auto';
    popover.style.bottom = 'auto';
    return;
  }

  if (topPct > 70) {
    popover.classList.add('tut-hotspot-popover--above');
    popover.style.top = 'auto';
    popover.style.bottom = `${Math.max(0, 100 - topPct)}%`;
  } else {
    popover.style.bottom = 'auto';
    popover.style.top = `${topPct}%`;
  }

  if (leftPct < 35) {
    popover.classList.add('tut-hotspot-popover--start');
    popover.style.left = `${Math.max(2, leftPct)}%`;
    popover.style.right = 'auto';
  } else if (leftPct > 65) {
    popover.classList.add('tut-hotspot-popover--end');
    popover.style.right = `${Math.max(2, 100 - leftPct)}%`;
    popover.style.left = 'auto';
  } else {
    popover.style.left = `${leftPct}%`;
    popover.style.right = 'auto';
  }
}

export function initHotspots(): void {
  pruneDisconnectedGroups();
  ensureDocListeners();

  document.querySelectorAll<HTMLElement>('.tut-hotspot-wrap').forEach((wrap) => {
    if (wrap.dataset.hotspotsReady === 'true') return;
    const markers = Array.from(wrap.querySelectorAll<HTMLElement>('[data-hotspot-n]'));
    if (markers.length === 0) return;

    const list = findHotspotList(wrap);
    if (!list) return;

    nextGroupId += 1;
    const groupId = nextGroupId;

    wrap.dataset.hotspotsReady = 'true';
    list.classList.add('tut-hotspot-list');
    const items = Array.from(list.children).filter(
      (el): el is HTMLLIElement => el.tagName === 'LI',
    );

    const popover = document.createElement('div');
    popover.className = 'tut-hotspot-popover';
    popover.id = `tut-hotspot-popover-${groupId}`;
    popover.setAttribute('role', 'tooltip');
    popover.hidden = true;

    const popoverNum = document.createElement('span');
    popoverNum.className = 'tut-hotspot-popover__num';
    popoverNum.setAttribute('aria-hidden', 'true');

    const popoverText = document.createElement('span');
    popoverText.className = 'tut-hotspot-popover__text';

    popover.append(popoverNum, popoverText);
    wrap.appendChild(popover);

    interface Pair {
      numLabel: string;
      marker: HTMLElement;
      li: HTMLLIElement;
    }

    const pairs: Pair[] = [];
    markers.forEach((marker) => {
      const rawNum = marker.dataset.hotspotN ?? '1';
      const idx = parseInt(rawNum, 10) - 1;
      const li = items[idx];
      if (!li) return;

      const targetId = li.id || `hs-${groupId}-${rawNum}`;
      li.id = targetId;
      marker.setAttribute('href', `#${targetId}`);
      if (!li.hasAttribute('tabindex')) {
        li.setAttribute('tabindex', '0');
      }

      pairs.push({ numLabel: rawNum, marker, li });
    });

    if (pairs.length === 0) return;

    let pinnedIdx: number | null = null;
    let transientIdx: number | null = null;

    const render = (): void => {
      const activeIdx = transientIdx ?? pinnedIdx;
      pairs.forEach((p, i) => {
        const isActive = i === activeIdx;
        p.marker.classList.toggle('tut-hotspot--active', isActive);
        p.li.classList.toggle('tut-hotspot-item--active', isActive);
        if (isActive) {
          p.marker.setAttribute('aria-describedby', popover.id);
        } else {
          p.marker.removeAttribute('aria-describedby');
        }
      });

      if (activeIdx === null) {
        popover.hidden = true;
        return;
      }

      const active = pairs[activeIdx];
      popoverNum.textContent = active.numLabel;
      popoverText.textContent = (active.li.textContent ?? '').trim().replace(/\s+/g, ' ');
      popover.hidden = false;
      positionPopover(popover, active.marker, wrap);
    };

    const clearOthers = (): void => {
      activeGroups.forEach((g) => {
        if (g.wrap !== wrap) g.clearAll();
      });
    };

    pairs.forEach(({ marker, li }, idx) => {
      marker.addEventListener('mouseenter', () => {
        transientIdx = idx;
        render();
      });
      marker.addEventListener('mouseleave', () => {
        if (transientIdx === idx) {
          transientIdx = null;
          render();
        }
      });
      marker.addEventListener('focus', () => {
        transientIdx = idx;
        render();
      });
      marker.addEventListener('blur', () => {
        if (transientIdx === idx) {
          transientIdx = null;
          render();
        }
      });
      marker.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearOthers();
        if (pinnedIdx === idx) {
          pinnedIdx = null;
          transientIdx = null;
          render();
        } else {
          pinnedIdx = idx;
          transientIdx = idx;
          render();
          li.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        }
      });

      li.addEventListener('mouseenter', () => {
        transientIdx = idx;
        render();
      });
      li.addEventListener('mouseleave', () => {
        if (transientIdx === idx) {
          transientIdx = null;
          render();
        }
      });
      li.addEventListener('focus', () => {
        transientIdx = idx;
        render();
      });
      li.addEventListener('blur', () => {
        if (transientIdx === idx) {
          transientIdx = null;
          render();
        }
      });
      li.addEventListener('click', (e) => {
        if (e.target instanceof Element && e.target.closest('a')) return;
        clearOthers();
        if (pinnedIdx === idx) {
          pinnedIdx = null;
          transientIdx = null;
        } else {
          pinnedIdx = idx;
          transientIdx = idx;
        }
        render();
      });
    });

    activeGroups.set(wrap, {
      wrap,
      list,
      clearAll: () => {
        if (pinnedIdx !== null || transientIdx !== null) {
          pinnedIdx = null;
          transientIdx = null;
          render();
        }
      },
      hasActive: () => pinnedIdx !== null || transientIdx !== null,
    });
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initHotspots);
  } else {
    initHotspots();
  }
}
