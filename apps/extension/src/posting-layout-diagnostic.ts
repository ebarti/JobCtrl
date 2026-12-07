const LAYOUT_RULES = [
  "heading_wrapper", "heading_group", "group_headings", "body_position", "box_tag", "body_marker_missing", "body_shape",
  "box_container", "box_marker", "container_text", "toggle_trailing_text", "prose_tag", "prose_editable", "prose_marker",
  "prose_role", "list_text", "list_empty", "list_child", "list_parent", "prose_empty",
] as const;
export type PostingLayoutRule = typeof LAYOUT_RULES[number];

const LAYOUT_TAGS = [
  "a", "article", "aside", "blockquote", "br", "button", "div", "em", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "input", "li", "main", "nav", "ol", "p", "section", "span", "strong", "table", "tbody", "td", "th", "tr", "ul",
] as const;
const rules = new Set<string>(LAYOUT_RULES);
const tags = new Set<string>([...LAYOUT_TAGS, "other"]);
const MAX_COUNT = 31;
const MAX_CHILDREN = 4;
const MAX_LAYOUT_LENGTH = 96;

export function isPostingLayoutDiagnostic(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_LAYOUT_LENGTH) return false;
  const [rule, parent, node, children, countText, ...extra] = value.split(":");
  if (!rule || !parent || !node || !children || !countText || extra.length ||
      !rules.has(rule) || (parent !== "none" && !tags.has(parent)) || (node !== "none" && !tags.has(node))) return false;
  const count = Number(countText);
  if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT || String(count) !== countText ||
      (node === "none" && count !== 0)) return false;
  if (count === 0) return children === "-";
  const childTags = children.split(",");
  return childTags.length === Math.min(count, MAX_CHILDREN) && childTags.every(tag => tags.has(tag));
}

export function buildPostingLayoutDiagnostic(
  rule: PostingLayoutRule, node: Element | null | undefined, parent: Element | null = node?.parentElement ?? null,
): string {
  const count = Math.min(node?.childElementCount ?? 0, MAX_COUNT);
  const children: string[] = [];
  if (node) {
    for (let index = 0; index < Math.min(count, MAX_CHILDREN); index++) {
      children.push(layoutTag(node.children.item(index)));
    }
  }
  return `${rule}:${layoutTag(parent)}:${layoutTag(node)}:${children.join(",") || "-"}:${count}`;
}

function layoutTag(node: Element | null | undefined): string {
  if (!node) return "none";
  const name = node.localName;
  return tags.has(name) ? name : "other";
}
