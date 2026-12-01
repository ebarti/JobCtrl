/** User-invoked reads of native controls on one hosted Lever application page. */
const opening = /^https:\/\/jobs\.lever\.co\/[A-Za-z0-9_-]+\/[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}\/(?:apply|thanks)$/;

type Kind = "answer" | "pdf" | "unsupported";
export interface PageControl { label: string; kind: Kind; type: string }
export interface LeverPage { pageUrl: string; snapshotId: string; controls: PageControl[] }
export type Observation = { pageUrl: string; text: string; observedAt: string };
export type CheckResult = { value: string } | { error: string };
type Control = HTMLElement;

function inspect(element: Control) {
  const native = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement;
  const label = element.getAttribute("aria-label") || (native && Array.from(element.labels ?? [], label => label.innerText).join(" ")) ||
    element.getAttribute("name") || element.id || element.localName;
  const type = element.getAttribute("role") || (native ? element.type : element.localName);
  let kind: Kind = "unsupported";
  if (native && !element.hasAttribute("role") && !element.matches(":disabled, [readonly]") &&
      !element.closest('[inert], [aria-disabled="true"]')) {
    if (element instanceof HTMLInputElement && element.type === "file" && !element.multiple) kind = "pdf";
    if (["text", "email", "tel", "url", "textarea", "select-one"].includes(type)) kind = "answer";
  }
  return { label: label.slice(0, 300), kind, type };
}

function inventory() {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]), select, textarea, button, [role="combobox"], [role="listbox"], [contenteditable="true"], iframe',
  )).filter(element => !element.closest('#jobctrl-autofill-root, [hidden], [inert], [aria-hidden="true"]') &&
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  if (nodes.length > 200) throw new Error("The page exceeds the supported control limit.");
  return nodes.map(element => {
    const meta = inspect(element);
    const native = element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement;
    const file = element instanceof HTMLInputElement && meta.kind === "pdf" ? element.files?.[0] : undefined;
    const options = element instanceof HTMLSelectElement ? Array.from(element.options, option =>
      [option.value, option.label, option.selected, option.matches(":disabled")]) : [];
    const state = JSON.stringify([meta, element.id, element.getAttribute("name"), native && element.required,
      element.getAttribute("accept"), meta.kind === "answer" && native ? element.value : null, options]);
    return { element, form: native ? element.form : null, file, meta, state };
  });
}

let snapshot: { page: LeverPage; rows: ReturnType<typeof inventory> } | undefined;

export function leverPage() {
  if (!opening.test(location.href) || !location.pathname.endsWith("/apply")) throw new Error("Open a supported Lever application page.");
  const rows = inventory();
  const page = { pageUrl: location.href, snapshotId: crypto.randomUUID(), controls: rows.map(row => row.meta) };
  snapshot = { page, rows };
  return page;
}

function current(id: string) {
  if (!snapshot || snapshot.page.snapshotId !== id || location.href !== snapshot.page.pageUrl)
    throw new Error("The page changed. Inspect the form again.");
  const rows = inventory();
  if (rows.length !== snapshot.rows.length || rows.some((row, i) => {
    const prior = snapshot!.rows[i]!;
    return row.element !== prior.element || row.form !== prior.form || row.file !== prior.file || row.state !== prior.state;
  })) throw new Error("The form changed. Inspect the form again.");
  return rows;
}

export function validatePage(id: string) { current(id); return { current: true }; }

export async function readControl(id: string, index: number, pdfSize: number): Promise<CheckResult> {
  const row = current(id)[index];
  if (!row || row.meta.kind === "unsupported") throw new Error("This control requires manual inspection.");
  const element = row.element;
  if (row.meta.kind === "pdf") {
    if (!row.file || row.file.size !== pdfSize || row.file.size > 16 * 1024 * 1024)
      throw new Error("Choose one file with the exact accepted PDF size (up to 16 MiB).");
    const digest = await crypto.subtle.digest("SHA-256", await row.file.arrayBuffer());
    current(id);
    return { value: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") };
  }
  if (element instanceof HTMLSelectElement) {
    const selected = element.selectedOptions[0];
    if (!selected || selected.matches(":disabled")) throw new Error("Choose an enabled dropdown option.");
    return { value: selected.label };
  }
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return { value: element.value };
  throw new Error("This control requires manual inspection.");
}

export function observeSelection(): Observation {
  if (!opening.test(location.href)) throw new Error("Open a supported Lever application or thanks page.");
  const selection = document.getSelection();
  const text = selection?.toString() ?? "";
  if (!selection || selection.rangeCount !== 1 || !text.trim() || text.length > 1000)
    throw new Error("Select up to 1,000 characters of visible page text first.");
  const ancestor = selection.getRangeAt(0).commonAncestorContainer;
  const element = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  if (!element || element.closest("input, textarea, [contenteditable], #jobctrl-autofill-root") ||
      !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
    throw new Error("Select visible page text outside a form control.");
  return { pageUrl: location.href, text, observedAt: new Date().toISOString() };
}
