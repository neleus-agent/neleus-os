/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The one DOMPurify policy for model- and document-authored markdown (chat bubbles and the working-doc
// preview). Replies and documents are untrusted text rendered into the same page as the approval cards, so:
//  - no <style> and no style= attribute: a stylesheet in a reply could restyle the page, for example turn an
//    Approve button into an invisible full-window layer that the next click lands on;
//  - no form controls (form, input, button, textarea, select): a reply cannot draw a control that looks
//    like part of the app;
//  - no overlay: no <dialog> (the browser positions an open one itself), no popover attributes (top layer),
//    and class only from a short list of inert renderer classes, so markup cannot borrow the app's own CSS
//    (for example a full-page positioned class) to lay a box over the cards that follow it;
//  - URLs only by an explicit scheme: http(s) and mailto links, in-page anchors, and inline data: images. A
//    relative or protocol-relative URL (//host/share) resolves against this file:// page, and on Windows a
//    file://host/share URL is fetched over SMB, which sends the user's NTLM hash to that host;
//  - no srcset or imagesrcset: DOMPurify tests a URL attribute's whole value against the scheme list, so a
//    candidate list that starts with https: could carry a later //host candidate past it;
//  - plain layout attributes (target, rel, width, height, colspan, rowspan, start, align) are not URLs and
//    are exempt from the scheme test; any element that keeps a target gets rel="noopener noreferrer".
export const SANITIZE_OPTS = Object.freeze({
  ADD_ATTR: ['target'],
  ADD_URI_SAFE_ATTR: ['target', 'rel', 'width', 'height', 'colspan', 'rowspan', 'start', 'align'],
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'link', 'meta', 'base', 'dialog'],
  FORBID_ATTR: ['style', 'srcset', 'imagesrcset', 'popover', 'popovertarget', 'popovertargetaction'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|data:image\/(?:png|gif|jpe?g|webp);base64,)/i,
});

// The class tokens untrusted markup may keep: code-highlight and language classes, and the few classes the
// markdown renderer itself emits (links, task items, diagram blocks). Every other token is dropped.
export const CLASS_TOKEN_OK = /^hljs(-[a-z0-9_-]+)?$|^language-[a-z0-9_+-]+$|^(?:chat-link|task-item|mermaid|mermaid-container)$/;

function keepSafeClasses(_node, data) {
  if (data.attrName !== 'class') return;
  const kept = String(data.attrValue || '').split(/\s+/).filter((t) => CLASS_TOKEN_OK.test(t));
  if (kept.length) data.attrValue = kept.join(' ');
  else data.keepAttr = false;
}

function relForTarget(node) {
  if (node && typeof node.hasAttribute === 'function' && node.hasAttribute('target')) node.setAttribute('rel', 'noopener noreferrer');
}

// The policy needs two hooks, and DOMPurify hooks belong to an instance. They go on a private instance made
// from the DOMPurify passed in, never on that one, so any other user of the same DOMPurify is not changed.
// A sanitizer that cannot carry the hooks is refused with a throw, so nothing renders without them.
const policyInstances = new WeakMap();
export function policyPurify(purify) {
  let inst = purify && policyInstances.get(purify);
  if (inst) return inst;
  if (typeof purify !== 'function') throw new Error('sanitizer cannot carry the policy hooks');
  inst = purify();
  if (!inst || typeof inst.addHook !== 'function' || typeof inst.sanitize !== 'function') throw new Error('sanitizer cannot carry the policy hooks');
  inst.addHook('uponSanitizeAttribute', keepSafeClasses);
  inst.addHook('afterSanitizeAttributes', relForTarget);
  policyInstances.set(purify, inst);
  return inst;
}
