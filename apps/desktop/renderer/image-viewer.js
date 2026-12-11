/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Explorer image viewer — zoom-to-cursor + drag-pan over the read-only <img>
// preview. This module is the only home of the CAMERA MATH (zoomAt / fit / the
// resize-vs-fit discipline). The LISTENERS are deliberately NOT window-global:
// a window-global mousemove/mouseup rig leaks and fights other drags, so this module uses pointer
// capture on the viewport, scoped and self-releasing.
// The image itself arrives as the fs:readImage data URL (15MB stat-gate + refusal apply there)
// — this module only moves the element, never the bytes.

const MIN_SCALE = 0.02, MAX_SCALE = 40;
const clampScale = (s) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));

export function createImageViewer(viewport, img) {
  const cam = { x: 0, y: 0, scale: 1 };
  let auto = true; // fit-mode: re-fit on viewport resize (splitter drag / mode flip) UNTIL the user zooms or pans — then the camera is theirs (the resize-vs-fit discipline)
  let raf = 0;

  function render() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; img.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.scale})`; });
  }

  // zoom toward a viewport point (mx,my) by factor f, keeping the image point under the cursor fixed
  function zoomAt(mx, my, f) {
    const ns = clampScale(cam.scale * f), k = ns / cam.scale;
    if (k === 1) return;
    cam.x = mx - (mx - cam.x) * k;
    cam.y = my - (my - cam.y) * k;
    cam.scale = ns;
    auto = false;
    render();
  }

  // frame the whole image in the viewport, centred (letterboxed — may upscale small images to fill)
  function fit() {
    const vw = viewport.clientWidth, vh = viewport.clientHeight, iw = img.naturalWidth, ih = img.naturalHeight;
    if (!vw || !vh || !iw || !ih) return; // hidden viewport / no image yet — the resize observer will land it
    cam.scale = clampScale(Math.min(vw / iw, vh / ih));
    cam.x = (vw - iw * cam.scale) / 2;
    cam.y = (vh - ih * cam.scale) / 2;
    auto = true;
    render();
  }
  const centerZoom = (f) => zoomAt(viewport.clientWidth / 2, viewport.clientHeight / 2, f);
  const actual = () => centerZoom(1 / cam.scale); // 100%, viewport centre fixed

  // a NEW image resets the camera to fit — the transform never carries between files (spec)
  img.addEventListener('load', fit);
  // viewport resized (divider dragged, dock mode flipped, window resized): re-fit only while auto —
  // once the user has zoomed/panned, a resize must not wipe their camera
  new ResizeObserver(() => { if (auto) fit(); }).observe(viewport);

  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015)); // exponential wheel feel
  }, { passive: false });

  // drag-pan: pointer capture on the viewport; +dx/+dy moves the image with the hand
  let drag = null; // { id, x, y }
  viewport.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add('panning');
    e.preventDefault();
  });
  viewport.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!dx && !dy) return;
    cam.x += dx; cam.y += dy; drag.x = e.clientX; drag.y = e.clientY;
    auto = false;
    render();
  });
  const endPan = (e) => { if (drag && (!e || e.pointerId === drag.id)) { drag = null; viewport.classList.remove('panning'); } };
  viewport.addEventListener('pointerup', endPan);
  viewport.addEventListener('pointercancel', endPan);

  // the floating controls (statically declared inside the viewport)
  viewport.querySelector('#iv-zoom-in')?.addEventListener('click', () => centerZoom(1.25));
  viewport.querySelector('#iv-zoom-out')?.addEventListener('click', () => centerZoom(0.8));
  viewport.querySelector('#iv-fit')?.addEventListener('click', fit);
  viewport.querySelector('#iv-actual')?.addEventListener('click', actual);
  // clicks on the controls must not start a pan
  viewport.querySelector('.iv-controls')?.addEventListener('pointerdown', (e) => e.stopPropagation());

  return { fit, actual, zoomAt, get scale() { return cam.scale; } };
}
