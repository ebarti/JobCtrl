const PRIVATE_CONTENT = "aside, footer, nav, [role='complementary'], [role='contentinfo'], [role='navigation'], form, input, select, textarea, button, [contenteditable], [role='textbox'], [role='search'], [role='combobox']";

type Bounds = { x: number; y: number; width: number; height: number };
type Region = {
  kind: string;
  tag: string;
  bounds: Bounds | null;
  visible: boolean;
  childCount: number;
  firstChild: boolean;
  h2Count: number;
  text?: Array<{ bounds: Bounds; text: string }>;
};

export type RenderedPostingSample = {
  capturedAt: string;
  responseStatus: number | null;
  readyState: DocumentReadyState;
  viewport: { width: number; height: number };
  regions: Region[];
};

export class PostingEvidenceCollector {
  private scope: Array<{ kind: string; element: HTMLElement; includeText: boolean }> = [];
  private sampled = false;
  private responseStatus: number | null = null;

  match(status: unknown): void {
    this.sampled = true;
    if (typeof status === "number") this.responseStatus = status;
  }

  note(kind: string, element: HTMLElement | null, includeText = false): void {
    if (element && this.scope.length < 20) this.scope.push({ kind, element, includeText });
  }

  finish(): RenderedPostingSample | null {
    if (!this.sampled) return null;
    const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
    const regions: Region[] = [];
    let remainingText = 2_000;
    for (const { kind, element, includeText } of this.scope) {
      if (element.closest(PRIVATE_CONTENT)) continue;
      const visibleInLayout = visible(element);
      const bounds = visibleInLayout ? viewportBounds(element.getBoundingClientRect(), viewport) : null;
      const text = bounds && includeText && remainingText > 0 ? visibleText(element, viewport, remainingText) : [];
      for (const span of text) remainingText -= span.text.length;
      regions.push({
        kind, tag: element.localName, bounds, visible: visibleInLayout,
        childCount: element.childElementCount, firstChild: element.parentElement?.firstElementChild === element,
        h2Count: element.querySelectorAll("h2").length, ...(text.length ? { text } : {}),
      });
    }
    return { capturedAt: new Date().toISOString(), responseStatus: this.responseStatus, readyState: document.readyState, viewport, regions };
  }
}

function visible(element: HTMLElement): boolean {
  return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    !element.closest("[hidden], [inert], [aria-hidden='true']");
}

function viewportBounds(rect: DOMRect, viewport: { width: number; height: number }): Bounds | null {
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const width = Math.min(viewport.width, rect.right) - x;
  const height = Math.min(viewport.height, rect.bottom) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

function visibleText(root: HTMLElement, viewport: { width: number; height: number }, limit: number): Array<{ bounds: Bounds; text: string }> {
  const spans: Array<{ bounds: Bounds; text: string }> = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let visited = 0; visited < 180 && limit > 0; visited++) {
    const node = walker.nextNode() as Text | null;
    if (!node) break;
    const owner = node.parentElement;
    if (!owner || owner.closest(PRIVATE_CONTENT) || !visible(owner)) continue;
    const end = Math.min(node.length, limit, 600);
    const text = node.data.slice(0, end).trim();
    if (!text) continue;
    range.setStart(node, 0);
    range.setEnd(node, end);
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
    // Keep only text nodes whose sampled visual lines are on screen and whose
    // centers hit their own element, so clipped content and overlays are omitted.
    if (!rects.length || !rects.every(rect => {
      const bounds = viewportBounds(rect, viewport);
      return bounds?.width === rect.width && bounds.height === rect.height &&
        owner.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })) continue;
    const bounds = viewportBounds(range.getBoundingClientRect(), viewport);
    if (!bounds) continue;
    spans.push({ bounds, text });
    limit -= text.length;
  }
  return spans;
}
