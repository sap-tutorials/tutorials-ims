// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';

let document: Document;

beforeEach(() => {
  vi.resetModules();
  document = window.document;
  document.body.innerHTML = '';
});

describe('hotspots', () => {
  it('binds focus/blur on marker to highlight list item and show/hide popover', async () => {
    document.body.innerHTML = `
      <div class="tut-hotspot-wrap">
        <img src="x.png" data-hotspots="1:10%,10%">
        <a class="tut-hotspot" href="#hs-x-1" aria-label="Callout 1" data-hotspot-n="1" style="left:10%;top:10%">1</a>
      </div>
      <ol>
        <li>Step one</li>
      </ol>`;
    const { initHotspots } = await import('../hotspots.js');
    initHotspots();

    const marker = document.querySelector('.tut-hotspot') as HTMLElement;
    const li = document.querySelector('li') as HTMLElement;
    const popover = document.querySelector('.tut-hotspot-popover') as HTMLElement;

    expect(popover).toBeTruthy();
    expect(popover.hidden).toBe(true);

    marker.dispatchEvent(new Event('focus'));
    expect(li.classList.contains('tut-hotspot-item--active')).toBe(true);
    expect(li.classList.contains('tut-hotspot--active')).toBe(false);
    expect(marker.classList.contains('tut-hotspot--active')).toBe(true);
    expect(popover.hidden).toBe(false);
    expect(popover.textContent).toContain('Step one');

    marker.dispatchEvent(new Event('blur'));
    expect(li.classList.contains('tut-hotspot-item--active')).toBe(false);
    expect(popover.hidden).toBe(true);
  });

  it('walks out of enclosing <figure class="tutorial-figure"> to pair with the following <ol>', async () => {
    document.body.innerHTML = `
      <figure class="tutorial-figure">
        <div class="tut-hotspot-wrap">
          <img src="screen.png" alt="Screenshot" data-zoomable="true" data-hotspots="1:20%,30% 2:91%,95%">
          <a class="tut-hotspot" href="#hs-1" aria-label="Callout 1" data-hotspot-n="1" style="left:20%;top:30%">1</a>
          <a class="tut-hotspot" href="#hs-2" aria-label="Callout 2" data-hotspot-n="2" style="left:91%;top:95%">2</a>
        </div>
        <figcaption class="tutorial-figcaption">Screenshot</figcaption>
      </figure>
      <ol>
        <li>Primary navigation bar</li>
        <li>Bottom-right status indicator</li>
      </ol>`;
    const { initHotspots } = await import('../hotspots.js');
    initHotspots();

    const markers = document.querySelectorAll<HTMLElement>('.tut-hotspot');
    const items = document.querySelectorAll<HTMLElement>('ol > li');
    const popover = document.querySelector('.tut-hotspot-popover') as HTMLElement;

    expect(items[0].getAttribute('tabindex')).toBe('0');
    expect(items[1].getAttribute('tabindex')).toBe('0');
    expect(markers[0].getAttribute('href')).toBe(`#${items[0].id}`);

    // Hovering marker 2 highlights marker 2 + item 2 and flips popover above & end-aligned
    markers[1].dispatchEvent(new MouseEvent('mouseenter'));
    expect(markers[1].classList.contains('tut-hotspot--active')).toBe(true);
    expect(items[1].classList.contains('tut-hotspot-item--active')).toBe(true);
    expect(items[1].classList.contains('tut-hotspot--active')).toBe(false);
    expect(popover.hidden).toBe(false);
    expect(popover.textContent).toContain('Bottom-right status indicator');
    expect(popover.classList.contains('tut-hotspot-popover--above')).toBe(true);
    expect(popover.classList.contains('tut-hotspot-popover--end')).toBe(true);

    markers[1].dispatchEvent(new MouseEvent('mouseleave'));
    expect(items[1].classList.contains('tut-hotspot-item--active')).toBe(false);
    expect(popover.hidden).toBe(true);
  });

  it('clicking marker stops propagation (preventing lightbox), pins popover, scrolls li, and Escape dismisses', async () => {
    document.body.innerHTML = `
      <figure class="tutorial-figure">
        <div class="tut-hotspot-wrap">
          <img src="screen.png" alt="Screenshot" data-zoomable="true" data-hotspots="1:50%,40%">
          <a class="tut-hotspot" href="#hs-1" aria-label="Callout 1" data-hotspot-n="1" style="left:50%;top:40%">1</a>
        </div>
        <figcaption class="tutorial-figcaption">Screenshot</figcaption>
      </figure>
      <ol>
        <li>Open the action menu</li>
      </ol>`;
    const { initHotspots } = await import('../hotspots.js');
    initHotspots();

    const docClickSpy = vi.fn();
    document.addEventListener('click', docClickSpy);

    const marker = document.querySelector('.tut-hotspot') as HTMLElement;
    const li = document.querySelector('li') as HTMLElement;
    const scrollSpy = vi.fn();
    li.scrollIntoView = scrollSpy;
    const popover = document.querySelector('.tut-hotspot-popover') as HTMLElement;

    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    marker.dispatchEvent(clickEv);

    expect(clickEv.defaultPrevented).toBe(true);
    expect(docClickSpy).not.toHaveBeenCalled();
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });
    expect(li.classList.contains('tut-hotspot-item--active')).toBe(true);
    expect(li.classList.contains('tut-hotspot--active')).toBe(false);
    expect(popover.hidden).toBe(false);
    expect(popover.textContent).toContain('Open the action menu');

    // Mouseleave keeps pinned state active
    marker.dispatchEvent(new MouseEvent('mouseleave'));
    expect(li.classList.contains('tut-hotspot-item--active')).toBe(true);
    expect(popover.hidden).toBe(false);

    // Escape clears pinned state
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(li.classList.contains('tut-hotspot-item--active')).toBe(false);
    expect(marker.classList.contains('tut-hotspot--active')).toBe(false);
    expect(popover.hidden).toBe(true);

    document.removeEventListener('click', docClickSpy);
  });

  it('hovering and focusing paired <li> highlights marker and scopes IDs across multiple hotspot images', async () => {
    document.body.innerHTML = `
      <figure class="tutorial-figure">
        <div class="tut-hotspot-wrap">
          <img src="a.png" alt="First">
          <a class="tut-hotspot" href="#hs-1" data-hotspot-n="1" style="left:30%;top:30%">1</a>
        </div>
        <figcaption>First</figcaption>
      </figure>
      <ol id="list-1"><li>First image callout</li></ol>
      <figure class="tutorial-figure">
        <div class="tut-hotspot-wrap">
          <img src="b.png" alt="Second">
          <a class="tut-hotspot" href="#hs-1" data-hotspot-n="1" style="left:60%;top:40%">1</a>
        </div>
        <figcaption>Second</figcaption>
      </figure>
      <ol id="list-2"><li>Second image callout</li></ol>`;
    const { initHotspots } = await import('../hotspots.js');
    initHotspots();

    const li1 = document.querySelector('#list-1 li') as HTMLElement;
    const li2 = document.querySelector('#list-2 li') as HTMLElement;
    const markers = document.querySelectorAll<HTMLElement>('.tut-hotspot');
    const popovers = document.querySelectorAll<HTMLElement>('.tut-hotspot-popover');

    expect(li1.id).not.toBe(li2.id);
    expect(markers[0].getAttribute('href')).toBe(`#${li1.id}`);
    expect(markers[1].getAttribute('href')).toBe(`#${li2.id}`);

    // Hovering list item 2 activates marker 2 + popover 2
    li2.dispatchEvent(new MouseEvent('mouseenter'));
    expect(markers[1].classList.contains('tut-hotspot--active')).toBe(true);
    expect(popovers[1].hidden).toBe(false);
    expect(popovers[1].textContent).toContain('Second image callout');

    li2.dispatchEvent(new MouseEvent('mouseleave'));
    expect(markers[1].classList.contains('tut-hotspot--active')).toBe(false);
    expect(popovers[1].hidden).toBe(true);

    // Focusing list item 1 activates marker 1 + popover 1
    li1.dispatchEvent(new Event('focus'));
    expect(markers[0].classList.contains('tut-hotspot--active')).toBe(true);
    expect(popovers[0].hidden).toBe(false);
    expect(popovers[0].textContent).toContain('First image callout');
  });

  it('clamps popover pixel coordinates inside .tut-hotspot-wrap bounds when layout dimensions exist', async () => {
    document.body.innerHTML = `
      <figure class="tutorial-figure">
        <div class="tut-hotspot-wrap">
          <img src="screen.png" alt="Screenshot">
          <a class="tut-hotspot" href="#hs-1" data-hotspot-n="1" style="left:96%;top:94%">1</a>
        </div>
        <figcaption>Screenshot</figcaption>
      </figure>
      <ol><li>Joule assistant trigger button at bottom right</li></ol>`;
    const { initHotspots } = await import('../hotspots.js');
    initHotspots();

    const wrap = document.querySelector('.tut-hotspot-wrap') as HTMLElement;
    const marker = document.querySelector('.tut-hotspot') as HTMLElement;
    const popover = document.querySelector('.tut-hotspot-popover') as HTMLElement;

    Object.defineProperty(wrap, 'clientWidth', { value: 700, configurable: true });
    Object.defineProperty(wrap, 'clientHeight', { value: 440, configurable: true });
    Object.defineProperty(popover, 'offsetWidth', { value: 260, configurable: true });
    Object.defineProperty(popover, 'offsetHeight', { value: 72, configurable: true });

    marker.dispatchEvent(new MouseEvent('mouseenter'));
    expect(popover.classList.contains('tut-hotspot-popover--px')).toBe(true);
    const leftPx = parseFloat(popover.style.left);
    const topPx = parseFloat(popover.style.top);
    expect(leftPx).toBeGreaterThanOrEqual(8);
    expect(leftPx + 260).toBeLessThanOrEqual(700 - 8);
    expect(topPx).toBeGreaterThanOrEqual(8);
    expect(topPx + 72).toBeLessThanOrEqual(440 - 8);
  });
});
