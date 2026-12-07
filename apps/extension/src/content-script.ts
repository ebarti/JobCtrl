import { PostingEvidenceCollector } from "./posting-inspection-evidence";
import { buildPostingLayoutDiagnostic, type PostingLayoutRule } from "./posting-layout-diagnostic";
import { leverPage, observeSelection, readControl, validatePage } from "./lever-controls";
import {
  linkedinPosting, POSTING_CAPTURE_MESSAGE, POSTING_CAPTURE_TEXT_LIMIT,
  type DescriptionExpansion, type DescriptionStage, type PostingCapturePageResponse,
} from "./posting-capture-protocol";
import { FormMappingResponseSchema, type FormQuestion, type FormSnapshot, type FormMappingResponse } from "@jobctrl/contracts";
import type {
  ExtensionAutofillProfileField,
  ExtensionAutofillProfileResponse,
} from "@jobctrl/contracts";

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export interface FieldTarget {
  id: string;
  descriptor: string;
  control: FormControl;
}

export interface AutofillSuggestion {
  id: string;
  target: FieldTarget;
  profilePath: string;
  profileLabel: string;
  sourceLabel: string;
  value: string;
  status: "missing" | "suggested";
  optionId: string | null;
  question: FormQuestion;
  rationale: string;
}

export type AutofillReviewResponse =
  | { ok: true; status: "review_opened"; suggestions: number; missing: number }
  | { ok: false; error: string; message: string };

let capturedForm:{snapshot:FormSnapshot;targets:FieldTarget[]}|null=null;
const OUTSIDE_POSTING = "aside, footer, nav, [role='complementary'], [role='contentinfo'], [role='navigation']";
const PARAGRAPH_CONTROLS = "button, span";
const EXPANDABLE_DESCRIPTION_BOX = "span[tabindex='-1'][data-testid='expandable-text-box']";
const DISPLAY_ONLY_DESCRIPTION_TOGGLE = "button[type='button'][aria-hidden='true'][data-testid='expandable-text-button']";
const MARKED_PROSE_TAGS = "a, abbr, b, blockquote, br, cite, code, del, div, em, h3, h4, h5, h6, i, ins, li, mark, ol, p, pre, s, small, span, strong, sub, sup, time, u, ul, wbr";
const MARKED_PROSE_ROLES = "[role='none'], [role='presentation'], [role='paragraph'], [role='heading'], [role='list'], [role='listitem'], a[role='link']";
const UNSAFE_DISCLOSURE_CONTEXT = "a, [href], form, label, [role='link'], [contenteditable], [aria-disabled='true']";
const FOLDED_DESCRIPTION = /(?:…|\.{3})\s*(?:show\s+)?more$/i;
const TERMINAL_ELLIPSIS = /(?:…|\.{3})$/;

type ParagraphExpansion = {
  jobId: string;
  before: string;
  beforeHeight: number;
  innerClip?: { element: HTMLElement; beforeHeight: number };
  mode: DescriptionExpansion["mode"];
  needsVisibleTail: boolean;
  expandedText?: string;
  scrolled: boolean;
  clicked: boolean;
};
let paragraphExpansion: ParagraphExpansion | undefined;
type DeferExpansion = (action: () => void) => void;

declare const chrome: {
  runtime: {
    onMessage: {
      addListener(
        listener: (message: unknown, sender: unknown, sendResponse: (response?: unknown) => void) => boolean | void,
      ): void;
    };
  };
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && typeof message === "object" && "type" in message) {
    const request = message as Record<string, unknown>;
    if (request.type === POSTING_CAPTURE_MESSAGE) {
      const evidence = request.inspect === true ? new PostingEvidenceCollector() : undefined;
      let expand: (() => void) | undefined;
      const expansionUntil = request.expandDescriptionUntil;
      const response = readPostingDescription(request.jobId, evidence,
        typeof expansionUntil === "number" && Date.now() < expansionUntil ? action => {
          expand = () => { if (Date.now() < expansionUntil) action(); };
        } : undefined);
      let sample;
      try { sample = evidence?.finish(); } catch { /* Diagnostics cannot change the reader decision. */ }
      expand?.();
      sendResponse(sample ? { ...response, sample } : response);
      return;
    }
    if (request.type === "jobctrl.lever.inspect" || request.type === "jobctrl.lever.observe" || request.type === "jobctrl.lever.check" || request.type === "jobctrl.lever.validate") {
      void (async () => {
        if (request.type === "jobctrl.lever.inspect") return leverPage();
        if (request.type === "jobctrl.lever.observe") return observeSelection();
        if (request.type === "jobctrl.lever.validate" && typeof request.snapshotId === "string") return validatePage(request.snapshotId);
        if (typeof request.snapshotId !== "string" || typeof request.index !== "number" || typeof request.pdfSize !== "number")
          throw new Error("Invalid control selection.");
        return readControl(request.snapshotId, request.index, request.pdfSize);
      })().then(sendResponse, (error: unknown) => sendResponse({ error: error instanceof Error ? error.message : "Inspection failed." }));
      return true;
    }
  }
  if (message && typeof message==="object" && (message as Record<string,unknown>).type==="jobctrl.autofill.capture"){
    sendResponse(captureAutofillForm());return true;
  }
  if (isAutofillProbeMessage(message)) {
    sendResponse({ ok: true, status: "autofill_ready" });
    return true;
  }
  if (isAutofillMessage(message)) {
    const result = showAutofillReview(message.profile,message.mapping);
    sendResponse(result);
    return true;
  }
  return undefined;
});

function readPostingDescription(
  expectedJobId: unknown, evidence?: PostingEvidenceCollector, deferExpansion?: DeferExpansion,
): PostingCapturePageResponse & { expansion?: DescriptionExpansion } {
  const posting = linkedinPosting(location.href);
  if (window !== window.top || !posting || posting.jobId !== expectedJobId) {
    return { outcome: "unavailable" };
  }
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const status = navigation?.responseStatus;
  // History API changes can update the address without loading new content.
  const navigationMatches = linkedinPosting(navigation?.name)?.jobId === posting.jobId;
  if (!navigationMatches) return { outcome: "unavailable" };
  evidence?.match(status);
  if (typeof status !== "number") return { outcome: "unavailable" };
  if (evidence) {
    for (const main of document.querySelectorAll<HTMLElement>("main, [role='main']")) evidence.note("main", main);
  }
  if (status === 429) return { outcome: "rate_limited" };
  // A partial response may contain a posting region without the complete body.
  if (status !== 200) return { outcome: "unavailable" };
  const modal = "dialog:modal, [aria-modal='true']";
  const openModal = Array.from(document.querySelectorAll<HTMLElement>(modal)).find(isVisiblePostingElement);
  if (openModal) {
    evidence?.note("modal", openModal);
    return { outcome: "loading", reason: "modal_open" };
  }
  const legacyDescriptions = document.querySelectorAll<HTMLElement>(
    ".jobs-description__content .jobs-box__html-content, #job-details, .description__text .show-more-less-html__markup",
  );
  let text = "";
  let postingText: string | undefined;
  let expansion: DescriptionExpansion | undefined;
  let emptyLegacyRegion = false;
  for (const candidate of legacyDescriptions) {
    if (candidate.closest(OUTSIDE_POSTING)) continue;
    evidence?.note("description_candidate", candidate);
    const candidateText = visiblePostingText(candidate);
    if (!candidateText) {
      emptyLegacyRegion = true;
      continue;
    }
    if (candidate.closest("form") || candidate.querySelector(`form, ${OUTSIDE_POSTING}`) ||
        hasConcealedPostingText(candidate)) {
      return { outcome: "loading", reason: "description_not_ready", stage: "content_excluded" };
    }
    if (text && text !== candidateText) {
      return { outcome: "loading", reason: "description_not_ready", stage: "sections_conflict" };
    }
    if (candidateText.length > POSTING_CAPTURE_TEXT_LIMIT) return { outcome: "unavailable" };
    evidence?.note("description", candidate, true);
    const panel = readPostingPanel(candidate, candidateText, posting.jobId, evidence);
    if (!text) postingText = panel;
    else if (postingText !== panel) postingText = undefined;
    text = candidateText;
  }
  if (!text) {
    const section = readSignedInPostingDescription(evidence);
    if (typeof section === "string") {
      const stage = section === "section_missing" && emptyLegacyRegion ? "visible_prose_missing" : section;
      return { outcome: "loading", reason: "description_not_ready", stage };
    }
    if ("layout" in section) return section;
    const { description, prose, blocks, displayOnlyToggle } = section;
    if (prose) {
      const reading = readExpandablePostingDescription(prose, description, blocks, posting.jobId, displayOnlyToggle, deferExpansion, evidence);
      text = reading.text;
      expansion = reading.expansion;
    } else {
      text = visiblePostingText(description);
    }
    if (!text) return { outcome: "loading", reason: "description_not_ready", stage: "visible_prose_missing" };
    if (text.length > POSTING_CAPTURE_TEXT_LIMIT) return { outcome: "unavailable" };
    evidence?.note("description", prose ?? description, true);
    const heading = readSignedInPostingHeading(description, posting.jobId, evidence);
    if (heading) postingText = boundedPostingText(heading, text);
  }
  return {
    outcome: "captured", capturedUrl: posting.url, description: text,
    ...(postingText ? { postingText } : {}),
    ...(expansion ? { expansion } : {}),
  };
}

function readExpandablePostingDescription(
  prose: HTMLElement, layout: HTMLElement, blocks: HTMLElement[] | null, jobId: string,
  displayOnlyToggle: HTMLButtonElement | null, deferExpansion?: DeferExpansion, evidence?: PostingEvidenceCollector,
): { text: string; expansion?: DescriptionExpansion } {
  const renderedBlocks = blocks?.map(block => {
    // When the marker has no box of its own, the verified outer DIV
    // contains only that marker and can supply the actual rendered text.
    const source = block === prose && getComputedStyle(block).display === "contents" ? layout : block;
    const rendered = visiblePostingText(source);
    const text = displayOnlyToggle && block.contains(displayOnlyToggle)
      ? removeDisclosureLabel(rendered, displayOnlyToggle, displayOnlyToggle) : rendered;
    return { block, text };
  });
  const rendered = renderedBlocks ? renderedBlocks.map(({ text }) => text).filter(Boolean).join("\n") : visiblePostingText(prose);
  const hiddenToggle = blocks && !displayOnlyToggle && prose.lastElementChild?.matches(DISPLAY_ONLY_DESCRIPTION_TOGGLE)
    ? prose.lastElementChild : null;
  if (hiddenToggle && (hiddenToggle.getAttribute("aria-expanded") === "false" || TERMINAL_ELLIPSIS.test(rendered))) return { text: "" };
  const controls = blocks ? (displayOnlyToggle ? [displayOnlyToggle] : []) :
    Array.from(prose.querySelectorAll<HTMLElement>(PARAGRAPH_CONTROLS));
  const more = controls.filter(control => isParagraphDisclosure(control, "more", displayOnlyToggle));
  const less = controls.filter(control => isParagraphDisclosure(control, "less", displayOnlyToggle));
  const fold = FOLDED_DESCRIPTION.exec(rendered);
  const clipped = clippedPostingProse(layout, blocks !== null);
  if (fold || more.length) {
    const [control] = more;
    evidence?.note("description_preview", prose, true);
    if (control) evidence?.note("description_more", control);
    if (!control || more.length !== 1 || less.length || control.getAttribute("aria-expanded") === "true") return { text: "" };
    const knownDisplayToggle = control === displayOnlyToggle;
    if (!fold && !clipped && !knownDisplayToggle) return { text: "" };
    const disclosureEllipsis = blocks && knownDisplayToggle && TERMINAL_ELLIPSIS.test(rendered);
    const before = blocks ? (disclosureEllipsis ? rendered.replace(TERMINAL_ELLIPSIS, "").trimEnd() : rendered) :
      fold ? rendered.slice(0, fold.index).trimEnd() : removeDisclosureLabel(rendered, control, displayOnlyToggle);
    if (!before || before.length > POSTING_CAPTURE_TEXT_LIMIT) return { text: "" };
    if (paragraphExpansion?.jobId !== jobId) {
      const innerClip = blocks && clipped && prose.contains(clipped)
        ? { element: clipped, beforeHeight: clipped.getBoundingClientRect().height } : undefined;
      paragraphExpansion = {
        jobId, before, beforeHeight: layout.getBoundingClientRect().height,
        ...(innerClip ? { innerClip } : {}),
        mode: clipped || (!fold && !disclosureEllipsis) ? "clip_removed" : "text_revealed",
        needsVisibleTail: knownDisplayToggle, scrolled: false, clicked: false,
      };
    }
    const state = paragraphExpansion;
    delete state.expandedText;
    if (deferExpansion && !state.clicked && state.before === before &&
        !Array.from(document.querySelectorAll<HTMLElement>("input[type='password']")).some(isVisiblePostingElement)) {
      deferExpansion(() => expandPostingParagraph(control, state));
    }
    return { text: "" };
  }

  // The text may extend below the viewport after expansion, but all bounded
  // prose blocks must be rendered without a collapsed or clipped container.
  if (!rendered || less.length > 1 || clipped || renderedBlocks?.some(({ block, text }) => hasUnrenderedProse(block, text))) return { text: "" };
  const [collapseControl] = less;
  if (collapseControl?.getAttribute("aria-expanded") === "false") return { text: "" };
  const text = collapseControl && !blocks ? removeDisclosureLabel(rendered, collapseControl, displayOnlyToggle) : rendered;
  const state = paragraphExpansion?.jobId === jobId ? paragraphExpansion : undefined;
  const layoutBounds = layout.getBoundingClientRect();
  if ((blocks || state?.needsVisibleTail) && !hasRenderedProseTail(prose, layoutBounds, collapseControl)) return { text: "" };
  if (!text || !state) return { text };

  const comparable = (value: string) => value.replace(/\s+/g, " ");
  const before = comparable(state.before);
  const after = comparable(text);
  const continuation = after.slice(before.length).trim();
  let beforeHeight = state.beforeHeight;
  let afterHeight = layoutBounds.height;
  const { innerClip } = state;
  if (afterHeight <= beforeHeight + 1 && innerClip && prose.contains(innerClip.element) &&
      isVisiblePostingElement(innerClip.element)) {
    // Removing an in-flow disclosure can shrink the wrapper while the same
    // previously clipped prose element grows.
    beforeHeight = innerClip.beforeHeight;
    afterHeight = innerClip.element.getBoundingClientRect().height;
  }
  const newProse = continuation && !/^(?:…|\.+)$/.test(continuation) && text.length > state.before.length;
  const unclip = state.mode === "clip_removed" && afterHeight > beforeHeight + 1 && (after === before || newProse);
  if (!after.startsWith(before) || !(state.mode === "clip_removed" ? unclip : newProse)) return { text: "" };
  if (state.expandedText !== text) {
    state.expandedText = text;
    return { text: "" };
  }
  return {
    text,
    ...(state.clicked ? { expansion: {
      mode: state.mode, beforeLength: state.before.length, afterLength: text.length,
      beforeHeight, afterHeight, clicks: 1,
    } } : {}),
  };
}

function removeDisclosureLabel(text: string, control: HTMLElement, displayOnlyToggle: HTMLButtonElement | null): string {
  const label = disclosureLabel(control, displayOnlyToggle);
  return label && text.endsWith(label) ? text.slice(0, -label.length).trimEnd() : "";
}

function displayOnlyParagraphToggle(paragraph: HTMLParagraphElement): HTMLButtonElement | null {
  const box = paragraph.firstElementChild;
  if (paragraph.childElementCount !== 1 || !box?.matches(EXPANDABLE_DESCRIPTION_BOX)) return null;
  return visibleDisplayOnlyToggle(box.lastElementChild);
}

function visibleDisplayOnlyToggle(toggle: Element | null): HTMLButtonElement | null {
  return toggle instanceof HTMLButtonElement && toggle.matches(DISPLAY_ONLY_DESCRIPTION_TOGGLE) &&
    (isParagraphDisclosure(toggle, "more", toggle) || isParagraphDisclosure(toggle, "less", toggle)) ? toggle : null;
}

type LayoutRejection = {
  outcome: "loading";
  reason: "description_not_ready";
  stage: "boundary_unrecognized";
  layout: string;
};

function rejectLayout(rule: PostingLayoutRule, node: Element | null | undefined, parent?: Element | null): LayoutRejection {
  return {
    outcome: "loading", reason: "description_not_ready", stage: "boundary_unrecognized",
    layout: buildPostingLayoutDiagnostic(rule, node, parent),
  };
}

function wrappedProseBlocks(container: HTMLDivElement, box: HTMLSpanElement): HTMLElement[] | LayoutRejection {
  const hasText = (node: Node) => node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim());
  if (container.childElementCount !== 1 || container.firstElementChild !== box) return rejectLayout("box_container", container);
  if (!box.matches(EXPANDABLE_DESCRIPTION_BOX)) return rejectLayout("box_marker", box);
  if (Array.from(container.childNodes).some(hasText)) return rejectLayout("container_text", container);

  const last = box.lastElementChild;
  const toggle = last?.matches(DISPLAY_ONLY_DESCRIPTION_TOGGLE) ? last : null;
  for (let sibling = toggle?.nextSibling; sibling; sibling = sibling.nextSibling) {
    if (hasText(sibling)) return rejectLayout("toggle_trailing_text", toggle);
  }

  for (const element of box.querySelectorAll("*")) {
    if (toggle?.contains(element)) continue;
    if (!(element instanceof HTMLElement) || !element.matches(MARKED_PROSE_TAGS)) return rejectLayout("prose_tag", element);
    if (element.matches("[contenteditable]")) return rejectLayout("prose_editable", element);
    if (element.matches("[data-testid='expandable-text-box']")) return rejectLayout("prose_marker", element);
    if (element.hasAttribute("role") && !element.matches(MARKED_PROSE_ROLES)) return rejectLayout("prose_role", element);
    if (element.matches("ul, ol")) {
      if (Array.from(element.childNodes).some(hasText)) return rejectLayout("list_text", element);
      if (element.childElementCount === 0) return rejectLayout("list_empty", element);
      const children = Array.from(element.children);
      const lastItem = children.findLastIndex(child => child instanceof HTMLLIElement);
      const invalidChild = children.find((child, index) => !(child instanceof HTMLLIElement) &&
        !(element instanceof HTMLUListElement && isListFormatting(child, lastItem >= 0 && index > lastItem)));
      if (invalidChild) return rejectLayout("list_child", invalidChild);
    }
    if (element instanceof HTMLLIElement && !element.parentElement?.matches("ul, ol")) return rejectLayout("list_parent", element);
  }

  // Keep the existing serialization of separate paragraphs and lists. Mixed
  // inline prose uses the marked box's browser-rendered spacing and breaks.
  const blocks = Array.from(box.children).filter(element => element !== toggle);
  if (!Array.from(box.childNodes).some(hasText) &&
      blocks.every(element => element instanceof HTMLParagraphElement || element instanceof HTMLUListElement || element instanceof HTMLOListElement)) {
    return blocks.length ? blocks : rejectLayout("prose_empty", box);
  }
  return [box];
}

function isListFormatting(child: Element, afterLastItem: boolean): boolean {
  if (child instanceof HTMLBRElement) return afterLastItem && !child.hasAttributes() && !child.hasChildNodes();
  return child instanceof HTMLSpanElement && child.nextElementSibling instanceof HTMLLIElement &&
    child.childElementCount === 0 && !child.textContent?.trim() && child.getAttributeNames().every(name => name === "class");
}

function hasUnrenderedProse(block: HTMLElement, rendered: string): boolean {
  const comparable = (text: string) => text.trim().replace(/\s+/g, " ");
  const visible = ` ${comparable(rendered)} `;
  return [block, ...block.querySelectorAll<HTMLElement>("*")].some(element => {
    if (element.closest(DISPLAY_ONLY_DESCRIPTION_TOGGLE) || !element.textContent?.trim() || isRenderedProseElement(element)) return false;
    const hidden = element.closest("[hidden]");
    // A genuinely display-none duplicate adds no missing source prose. Any
    // unique text or concealed in-layout text leaves completeness ambiguous.
    if (!(hidden instanceof HTMLElement) || !block.contains(hidden) || getComputedStyle(hidden).display !== "none") return true;
    const duplicate = comparable(hidden.textContent ?? "");
    return !duplicate || !visible.includes(` ${duplicate} `);
  });
}

function isRenderedProseElement(element: HTMLElement | null): boolean {
  while (element) {
    const style = getComputedStyle(element);
    if (style.display !== "contents") return isVisiblePostingElement(element);
    if (style.visibility !== "visible" || style.opacity === "0" || style.contentVisibility === "hidden" ||
        element.closest("[hidden], [inert], [aria-hidden='true']")) return false;
    element = element.parentElement;
  }
  return false;
}

function disclosureLabel(control: HTMLElement, displayOnlyToggle: HTMLButtonElement | null): string {
  if (control !== displayOnlyToggle) return visiblePostingText(control);
  // This native button is hidden from assistive technology while visibly
  // disclosing the paragraph. Only its own aria-hidden may be ignored.
  return control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !control.closest("[hidden], [inert]") &&
    !control.parentElement?.closest("[aria-hidden='true']") ? control.innerText.trim() : "";
}

function isParagraphDisclosure(control: HTMLElement, action: "more" | "less", displayOnlyToggle: HTMLButtonElement | null): boolean {
  if (!(control instanceof HTMLButtonElement) && !(control instanceof HTMLSpanElement)) return false;
  const semanticButton = control.closest("button, [role='button']");
  if (semanticButton && semanticButton !== control) return false;
  if (!semanticButton && (control.childElementCount || getComputedStyle(control).cursor !== "pointer")) return false;
  if ((control instanceof HTMLButtonElement && (control.disabled || control.form)) ||
      control.matches("[aria-haspopup]:not([aria-haspopup='false']), [popovertarget], [commandfor]") ||
      control.closest(UNSAFE_DISCLOSURE_CONTEXT) || control.querySelector("a, button, input, [role='link']")) return false;
  const label = disclosureLabel(control, displayOnlyToggle).toLowerCase();
  return label === action || label === `show ${action}` ||
    (control === displayOnlyToggle && action === "more" && FOLDED_DESCRIPTION.test(label));
}

function expandPostingParagraph(control: HTMLElement, state: ParagraphExpansion): void {
  const canClick = () => Array.from(control.getClientRects()).some(rect => rect.width > 0 && rect.height > 0 &&
    control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)));
  if (!canClick() && !state.scrolled) {
    state.scrolled = true;
    control.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  }
  if (!canClick()) return;
  state.clicked = true;
  control.click();
}

function hasRenderedProseTail(
  prose: HTMLElement, bounds: DOMRect, collapseControl: HTMLElement | undefined,
): boolean {
  const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
  let tail: Text | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && !collapseControl?.contains(node) &&
        node.data.trim() && isRenderedProseElement(node.parentElement)) tail = node;
  }
  if (!tail) return false;
  const end = tail.data.trimEnd().length;
  const range = document.createRange();
  range.setStart(tail, end - 1);
  range.setEnd(tail, end);
  const rect = range.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
}

function clippedPostingProse(layout: HTMLElement, marked: boolean): HTMLElement | undefined {
  return [layout, ...layout.querySelectorAll(marked ? "*" : "span, p, div, ol, ul, li")].find((element): element is HTMLElement => {
    if (!(element instanceof HTMLElement) || !isVisiblePostingElement(element)) return false;
    const style = getComputedStyle(element);
    const clipped = (overflow: string) => overflow === "hidden" || overflow === "clip";
    return (style.webkitLineClamp !== "none" && style.webkitLineClamp !== "") ||
      (clipped(style.overflowY) && element.scrollHeight > element.clientHeight + 1) ||
      (clipped(style.overflowX) && element.scrollWidth > element.clientWidth + 1);
  });
}

function readSignedInPostingDescription(evidence?: PostingEvidenceCollector):
  { description: HTMLElement; prose: HTMLElement | null; blocks: HTMLElement[] | null; displayOnlyToggle: HTMLButtonElement | null } |
  DescriptionStage | LayoutRejection {
  const mains = Array.from(document.querySelectorAll<HTMLElement>("main, [role='main']")).filter(isVisiblePostingElement);
  if (mains.length > 1) return "sections_conflict";
  const primary = mains[0] ?? document;
  const headings = Array.from(primary.querySelectorAll<HTMLHeadingElement>("h2")).filter(heading =>
    !heading.closest(OUTSIDE_POSTING) && visiblePostingText(heading).toLowerCase() === "about the job",
  );
  for (const heading of headings) evidence?.note("description_heading", heading, true);
  const [heading] = headings;
  if (!heading) return "section_missing";
  if (headings.length !== 1) return "sections_conflict";

  // The signed-in page groups the wrapped heading and the description as
  // siblings. A wider ancestor also contains unrelated posting sections.
  const label = heading.parentElement;
  const group = label?.parentElement;
  const description = label?.nextElementSibling;
  if (label instanceof HTMLElement) evidence?.note("heading_wrapper", label);
  if (group instanceof HTMLElement) evidence?.note("description_group", group);
  if (description instanceof HTMLElement) evidence?.note("description_candidate", description);
  if (!(label instanceof HTMLDivElement) || label.childElementCount !== 1) return rejectLayout("heading_wrapper", label);
  if (!(group instanceof HTMLDivElement)) return rejectLayout("heading_group", group);
  if (group.querySelectorAll("h2").length !== 1) return rejectLayout("group_headings", group);
  const inlineDescription = description instanceof HTMLParagraphElement && group.lastElementChild === description;
  let prose: HTMLElement | null = inlineDescription ? description : null;
  let blocks: HTMLElement[] | null = null;
  let displayOnlyToggle = inlineDescription ? displayOnlyParagraphToggle(description) : null;
  if (description instanceof HTMLDivElement) {
    // An expandable DIV must use the paragraph reader even in the generic
    // DIV position, so a folded preview cannot fall through to innerText.
    const box = description.querySelector("[data-testid='expandable-text-box']");
    if (box) {
      if (group.lastElementChild !== description) return rejectLayout("body_position", description);
      if (!(box instanceof HTMLSpanElement)) return rejectLayout("box_tag", box);
      const wrapped = wrappedProseBlocks(description, box);
      if (!Array.isArray(wrapped)) return wrapped;
      blocks = wrapped;
      prose = box;
      displayOnlyToggle = visibleDisplayOnlyToggle(box.lastElementChild);
    } else if (group.firstElementChild !== label) {
      return rejectLayout("body_marker_missing", description);
    }
  } else if (!inlineDescription) {
    return rejectLayout("body_shape", description, group);
  }
  if (description.querySelector(`h1, h2, [role='heading'][aria-level='1'], [role='heading'][aria-level='2'], form, input, textarea, select, [contenteditable], ${OUTSIDE_POSTING}`) ||
      hasConcealedPostingText(description, displayOnlyToggle)) {
    return "content_excluded";
  }
  const visibleProse = blocks ? blocks.some(isRenderedProseElement) : prose ? isVisiblePostingElement(prose) :
    Array.from(description.querySelectorAll<HTMLElement>("p, ol, ul, [role='paragraph'], [role='list']")).some(isVisiblePostingElement);
  return visibleProse ? { description, prose, blocks, displayOnlyToggle } : "visible_prose_missing";
}

function readSignedInPostingHeading(description: HTMLElement, jobId: string, evidence?: PostingEvidenceCollector): string | undefined {
  const main = description.closest("main, [role='main']");
  const group = description.parentElement;
  const titleParts = document.title.trim().split(" | ");
  if (!main || !group || titleParts.pop() !== "LinkedIn") return undefined;
  const employer = titleParts.pop()?.trim();
  const expectedTitle = titleParts.join(" | ").trim();
  if (!employer || !expectedTitle) return undefined;

  const headings = Array.from(main.querySelectorAll<HTMLParagraphElement>("p")).flatMap(title => {
    const titleText = visiblePostingText(title);
    if (title.textContent?.trim() !== expectedTitle || title.closest(OUTSIDE_POSTING) ||
        !(title.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING) ||
        titleText !== expectedTitle || hasConcealedPostingText(title)) return [];
    const titleWrapper = title.parentElement;
    const card = titleWrapper?.parentElement;
    const company = titleWrapper?.previousElementSibling;
    if (!(titleWrapper instanceof HTMLDivElement) || titleWrapper.childElementCount !== 1 ||
        !(card instanceof HTMLDivElement) || card.contains(group) || card.querySelector("h2") ||
        !(company instanceof HTMLDivElement)) return [];

    // The title lives next to the named company links in the primary header
    // card. A card linking to another job cannot corroborate this posting.
    const jobLinks = Array.from(card.querySelectorAll<HTMLAnchorElement>("a[href]"))
      .map(link => linkedinPosting(link.href)).filter(posting => posting !== null);
    if (jobLinks.some(posting => posting.jobId !== jobId)) return [];
    const companyLinks = Array.from(company.querySelectorAll<HTMLAnchorElement>("a[href]")).filter(link => {
      if (!URL.canParse(link.href)) return false;
      const url = new URL(link.href);
      return url.origin === location.origin && url.pathname.startsWith("/company/") && isVisiblePostingElement(link) &&
        !hasConcealedPostingText(link);
    });
    const visibleCompany = companyLinks.find(link => visiblePostingText(link) === employer);
    if (visibleCompany || companyLinks.some(link => link.getAttribute("aria-label") === `Company, ${employer}.`)) {
      return [{ title, company: visibleCompany ?? null, text: visibleCompany ? `${titleText}\n${employer}` : titleText }];
    }
    return [];
  });
  const [heading] = headings;
  if (!heading || headings.length !== 1) return undefined;
  evidence?.note("title", heading.title, true);
  evidence?.note("company", heading.company, true);
  return heading.text;
}

function hasConcealedPostingText(element: HTMLElement, disclosure: HTMLButtonElement | null = null): boolean {
  // innerText omits non-rendered text but can include text under opacity,
  // inert or aria-hidden. Decline an ambiguous capture without changing the DOM.
  return Array.from(element.querySelectorAll<HTMLElement>("*")).some(child => {
    if (!(child instanceof HTMLElement) || disclosure?.contains(child) ||
        !child.textContent?.trim() || isVisiblePostingElement(child)) return false;
    return child.checkVisibility({ checkVisibilityCSS: true }) ||
      (getComputedStyle(child).display === "contents" && Boolean(child.closest("[hidden], [inert], [aria-hidden='true']")));
  });
}

function readPostingPanel(description: HTMLElement, text: string, jobId: string, evidence?: PostingEvidenceCollector): string | undefined {
  const memberPane = description.closest(".jobs-details__main-content, .jobs-search__job-details--container");
  const pane = memberPane ?? description.closest(".core-rail");
  if (!pane) return undefined;

  const title = pane.querySelector<HTMLElement>(memberPane
    ? ".job-details-jobs-unified-top-card__job-title h1, h1.job-details-jobs-unified-top-card__job-title, h1.jobs-unified-top-card__job-title"
    : ".top-card-layout h1.top-card-layout__title, h1.topcard__title");
  const titleText = visiblePostingText(title);
  if (!titleText || !title) return undefined;
  const titleLink = title.closest<HTMLAnchorElement>("a[href]") ?? title.querySelector<HTMLAnchorElement>("a[href]");
  if (titleLink && linkedinPosting(titleLink.href)?.jobId !== jobId) return undefined;

  const employer = pane.querySelector<HTMLElement>(memberPane
    ? ".job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name"
    : ".top-card-layout .topcard__org-name-link");
  const location = pane.querySelector<HTMLElement>(memberPane
    ? ".job-details-jobs-unified-top-card__primary-description-container [itemprop='jobLocation'], .jobs-unified-top-card__bullet"
    : ".top-card-layout .topcard__flavor--bullet");
  evidence?.note("title", title, true);
  evidence?.note("company", employer, true);
  evidence?.note("location", location, true);
  const heading = [titleText, visiblePostingText(employer), visiblePostingText(location)]
    .filter(Boolean).join("\n");
  return boundedPostingText(heading, text);
}

function boundedPostingText(heading: string, text: string): string | undefined {
  const postingText = `${heading}\n\n${text}`;
  return postingText.length <= POSTING_CAPTURE_TEXT_LIMIT ? postingText : undefined;
}

function isVisiblePostingElement(element: HTMLElement | null): boolean {
  return element !== null && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !element.closest("[hidden], [inert], [aria-hidden='true']");
}

function visiblePostingText(element: HTMLElement | null): string {
  return element && isVisiblePostingElement(element) ? element.innerText.trim() : "";
}

export function showAutofillReview(
  profile: ExtensionAutofillProfileResponse,
  mapping: FormMappingResponse,
  doc: Document = document,
  pageUrl = location.href,
): AutofillReviewResponse {
  if (!isHttpUrl(pageUrl)) {
    renderOverlay(doc, [], "JobCtrl autofill is available only on http(s) application forms.");
    return {
      ok: false,
      error: "unsupported_page",
      message: "JobCtrl autofill is available only on http(s) application forms.",
    };
  }
  if(!capturedForm || capturedForm.snapshot.snapshotId!==mapping.snapshotId || profile.profileVersion!==mapping.profileVersion || capturedForm.snapshot.pageUrl!==pageUrl || JSON.stringify(capturedForm.snapshot.questions)!==JSON.stringify(questionsForTargets(capturedForm.targets)))return {ok:false,error:"stale_form_snapshot",message:"The form changed; reopen autofill review."};
  const suggestions = buildAutofillSuggestions(profile.fields,capturedForm.targets,mapping);
  const missing = suggestions.filter((suggestion) => suggestion.status === "missing").length;
  renderOverlay(doc, suggestions, suggestions.length ? null : "No supported fields were detected on this form.");
  return { ok: true, status: "review_opened", suggestions: suggestions.length - missing, missing };
}

export function collectFieldTargets(root: ParentNode = document): FieldTarget[] {
  const controls = Array.from(root.querySelectorAll("input, select, textarea")).filter(isFillableControl);
  const seenGroups=new Set<string>();
  return controls.filter(control=>{
    if(!(control instanceof HTMLInputElement) || control.type!=="radio" || !control.name)return true;
    const group=JSON.stringify([control.form?Array.from(control.ownerDocument.forms).indexOf(control.form):-1,control.name]);
    if(seenGroups.has(group))return false;seenGroups.add(group);return true;
  }).map((control, index) => ({
    id: `jh-field-${index}`,
    descriptor: fieldDescriptor(control),
    control,
  }));
}

export function captureAutofillForm(doc:Document=document,pageUrl=location.href):FormSnapshot{
  const targets=collectFieldTargets(doc);
  const snapshot:FormSnapshot={snapshotId:Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,"0")).join(""),pageUrl,questions:questionsForTargets(targets)};
  capturedForm={snapshot,targets};return snapshot;
}

function questionsForTargets(targets:readonly FieldTarget[]):FormQuestion[]{
  return targets.map(target=>{
    const control=target.control;
    let control_type:FormQuestion["control_type"]="text";
    let options:FormQuestion["options"]=[];
    if(control instanceof HTMLSelectElement){control_type="select";options=Array.from(control.options).map((option,index)=>({option_id:`${target.id}:option:${index}`,label:`${option.textContent??""} [${option.value}]`}));}
    else if(control instanceof HTMLInputElement && control.type==="radio") {control_type="radio";options=radioGroupControls(control).filter(isFillableControl).map((option,index)=>({option_id:`${target.id}:option:${index}`,label:inputOptionDescriptor(option)}));}
    else if(control instanceof HTMLInputElement && control.type==="checkbox"){control_type="checkbox";options=[{option_id:`${target.id}:checked:true`,label:`Checked: ${fieldDescriptor(control)}`},{option_id:`${target.id}:checked:false`,label:`Unchecked: ${fieldDescriptor(control)}`}];}
    return {question_id:target.id,descriptor:fieldDescriptor(control),control_type,options};
  });
}

export function buildAutofillSuggestions(fields:readonly ExtensionAutofillProfileField[],targets:readonly FieldTarget[],mapping:FormMappingResponse):AutofillSuggestion[]{
  const questions=questionsForTargets(targets);
  return mapping.mappings.filter(row=>row.decision!=="unmapped").map(row=>{
    const target=targets.find(target=>target.id===row.question_id);
    const question=questions.find(question=>question.question_id===row.question_id);
    const field=fields.find(field=>field.path===row.fact_id);
    if(!target || !question || (row.decision==="mapped" && !field))throw new Error("Invalid form mapping binding.");
    return {id:row.question_id,target,question,profilePath:row.fact_id??"",profileLabel:field?.label??target.descriptor,sourceLabel:field?.source.label??"Saved profile",value:row.value,optionId:row.option_id,rationale:row.rationale,status:row.decision==="mapped"?"suggested":"missing"};
  });
}

export function applyAcceptedSuggestions(suggestions: readonly AutofillSuggestion[]): number {
  let filled = 0;
  for (const suggestion of suggestions) {
    if (suggestion.status !== "suggested") {
      continue;
    }
    if (setControlValue(suggestion)) {
      filled += 1;
    }
  }
  return filled;
}

function renderOverlay(doc: Document, suggestions: AutofillSuggestion[], emptyMessage: string | null): void {
  doc.getElementById("jobctrl-autofill-root")?.remove();
  const root = doc.createElement("aside");
  root.id = "jobctrl-autofill-root";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "JobCtrl autofill suggestions");
  Object.assign(root.style, {
    position: "fixed",
    top: "16px",
    right: "16px",
    zIndex: "2147483647",
    width: "360px",
    maxHeight: "80vh",
    overflow: "auto",
    border: "1px solid #94a3b8",
    borderRadius: "8px",
    padding: "12px",
    color: "#0f172a",
    background: "#ffffff",
    boxShadow: "0 12px 32px rgba(15, 23, 42, 0.24)",
    font: "14px system-ui, sans-serif",
  });
  const title = doc.createElement("h2");
  title.textContent = "JobCtrl autofill";
  Object.assign(title.style, { margin: "0 0 8px", fontSize: "16px" });
  root.append(title);

  if (emptyMessage) {
    const empty = doc.createElement("p");
    empty.textContent = emptyMessage;
    root.append(empty);
  } else {
    const form = doc.createElement("form");
    const selectedSuggestionIndexes = new Set<number>();
    form.addEventListener("submit", (event) => event.preventDefault());
    suggestions.forEach((suggestion, index) => {
      const label = doc.createElement("label");
      Object.assign(label.style, { display: "block", margin: "8px 0", lineHeight: "1.3" });
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = suggestion.status === "suggested";
      checkbox.disabled = suggestion.status === "missing";
      checkbox.dataset.suggestionIndex = String(index);
      if (suggestion.status === "suggested") {
        selectedSuggestionIndexes.add(index);
      }
      checkbox.addEventListener("change", (event) => {
        if (!event.isTrusted) {
          checkbox.checked = selectedSuggestionIndexes.has(index);
          return;
        }
        if (checkbox.checked) {
          selectedSuggestionIndexes.add(index);
        } else {
          selectedSuggestionIndexes.delete(index);
        }
      });
      label.append(checkbox, ` ${suggestion.profileLabel}`);
      const detail = doc.createElement("div");
      const formField = suggestion.target.descriptor ? `Form field: ${suggestion.target.descriptor}` : "Form field: detected control";
      detail.textContent =
        suggestion.status === "suggested"
          ? `Profile value ready · ${suggestion.sourceLabel} · ${formField}`
          : `Not in your profile · ${suggestion.sourceLabel} · ${formField}`;
      Object.assign(detail.style, { color: "#475569", fontSize: "12px", marginLeft: "22px" });
      label.append(detail);
      form.append(label);
    });
    const fill = doc.createElement("button");
    fill.type = "button";
    fill.textContent = "Fill selected";
    fill.addEventListener("click", (event) => {
      if (!event.isTrusted) {
        status.textContent = "Use the extension review control to fill selected fields.";
        return;
      }
      const selected = suggestions.filter(
        (suggestion, index) => suggestion.status === "suggested" && selectedSuggestionIndexes.has(index),
      );
      const count = applyAcceptedSuggestions(selected);
      status.textContent = `Filled ${count} field${count === 1 ? "" : "s"}. Review the form before submitting.`;
    });
    const close = doc.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.addEventListener("click", () => root.remove());
    Object.assign(close.style, { marginLeft: "8px" });
    const status = doc.createElement("p");
    status.setAttribute("role", "status");
    status.textContent = "Review each value before filling.";
    Object.assign(status.style, { color: "#475569", fontSize: "12px" });
    form.append(fill, close, status);
    root.append(form);
  }
  doc.body.append(root);
}

function setControlValue(suggestion:AutofillSuggestion):boolean{
  const control=suggestion.target.control;
  if(!isFillableControl(control) || JSON.stringify(questionsForTargets([suggestion.target])[0])!==JSON.stringify(suggestion.question))return false;
  const optionIndex=suggestion.question.options.findIndex(option=>option.option_id===suggestion.optionId);
  if(control instanceof HTMLSelectElement){
    const option=control.options[optionIndex];if(!option || option.disabled)return false;control.selectedIndex=optionIndex;
  }else if(control instanceof HTMLInputElement && control.type==="radio"){
    const group=radioGroupControls(control).filter(isFillableControl);const selected=group[optionIndex];if(!selected)return false;
    for(const radio of group)radio.checked=radio===selected;dispatchFormEvents(selected);return true;
  }else if(control instanceof HTMLInputElement && control.type==="checkbox"){
    if(optionIndex<0)return false;control.checked=optionIndex===0;
  }else{if(suggestion.optionId!==null)return false;control.value=suggestion.value;}
  dispatchFormEvents(control);return true;
}

function isFillableControl(control: Element): control is FormControl {
  if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) {
    return false;
  }
  if (control.closest("#jobctrl-autofill-root"))return false;
  if (control.disabled) {
    return false;
  }
  if (control.matches(":disabled")) {
    return false;
  }
  if ((control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) && control.readOnly) {
    return false;
  }
  if (control instanceof HTMLInputElement) {
    if (["button", "file", "hidden", "image", "password", "reset", "submit"].includes(control.type)) {
      return false;
    }
  }
  return isVisibleElement(control);
}

function isVisibleElement(control: HTMLElement): boolean {
  if (!control.isConnected) {
    return false;
  }
  const view = control.ownerDocument.defaultView;
  if (!view) {
    return true;
  }
  for (let current: Element | null = control; current; current = current.parentElement) {
    if (!(current instanceof view.HTMLElement)) {
      continue;
    }
    if (current.hidden || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") {
      return false;
    }
    const style = view.getComputedStyle(current);
    const clipPath = style.clipPath;
    const clip = style.clip;
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse" ||
      style.opacity === "0" ||
      style.pointerEvents === "none" ||
      (clipPath !== "" && clipPath !== "none") ||
      (clip !== "" && clip !== "auto")
    ) {
      return false;
    }
  }
  return hasVisibleRenderedBox(control, view);
}

function hasVisibleRenderedBox(control: HTMLElement, view: Window): boolean {
  const rects = Array.from(control.getClientRects());
  const candidates = rects.length > 0 ? rects : [control.getBoundingClientRect()];
  return candidates.some((rect) => isVisibleRect(rect) && intersectsViewport(rect, view));
}

function isVisibleRect(rect: DOMRect | DOMRectReadOnly): boolean {
  return (
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.right) &&
    Number.isFinite(rect.bottom) &&
    rect.width >= 1 &&
    rect.height >= 1
  );
}

function intersectsViewport(rect: DOMRect | DOMRectReadOnly, view: Window): boolean {
  const width = view.innerWidth || controlViewportWidth(view);
  const height = view.innerHeight || controlViewportHeight(view);
  if (width <= 0 || height <= 0) {
    return true;
  }
  return rect.right > 0 && rect.bottom > 0 && rect.left < width && rect.top < height;
}

function controlViewportWidth(view: Window): number {
  return view.document.documentElement.clientWidth || view.document.body.clientWidth || 0;
}

function controlViewportHeight(view: Window): number {
  return view.document.documentElement.clientHeight || view.document.body.clientHeight || 0;
}

function fieldDescriptor(control: FormControl): string {
  return normalize(
    [
      control.getAttribute("aria-label"),
      control.getAttribute("placeholder"),
      control.getAttribute("autocomplete"),
      control.getAttribute("name"),
      control.id,
      ...Array.from(control.labels ?? []).map((label) => label.textContent),
      closestLabel(control),
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function closestLabel(control: FormControl): string {
  const label = control.closest("label");
  return label?.textContent ?? "";
}

function radioGroupControls(control: HTMLInputElement): HTMLInputElement[] {
  if (!control.name) {
    return [control];
  }
  const root = control.form ?? control.ownerDocument;
  return Array.from(root.querySelectorAll<HTMLInputElement>("input[type='radio']")).filter(
    (candidate) => candidate.name === control.name,
  );
}

function inputOptionDescriptor(control: HTMLInputElement): string {
  return normalize(
    [
      control.value,
      control.getAttribute("aria-label"),
      control.getAttribute("title"),
      ...Array.from(control.labels ?? []).map((label) => label.textContent),
      closestLabel(control),
    ]
      .filter(Boolean)
      .join(" "),
  );
}

function dispatchFormEvents(control: FormControl): void {
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

function isHttpUrl(urlText: string | undefined): boolean {
  if (!urlText) {
    return false;
  }
  try {
    const protocol = new URL(urlText).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function isAutofillProbeMessage(value: unknown): value is { type: "jobctrl.autofill.probe" } {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<string, unknown>).type === "jobctrl.autofill.probe",
  );
}

function isAutofillMessage(value: unknown): value is {
  type: "jobctrl.autofill.review";
  profile: ExtensionAutofillProfileResponse;
  mapping: FormMappingResponse;
} {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<string, unknown>).type === "jobctrl.autofill.review" &&
      isProfileResponse((value as Record<string, unknown>).profile) && FormMappingResponseSchema.safeParse((value as Record<string,unknown>).mapping).success,
  );
}

function isProfileResponse(value: unknown): value is ExtensionAutofillProfileResponse {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<string, unknown>).ok === true &&
      Array.isArray((value as Record<string, unknown>).fields),
  );
}
