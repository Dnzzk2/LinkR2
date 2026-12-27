import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { toMarkdown, type Options } from "mdast-util-to-markdown";
import { decodeString } from "micromark-util-decode-string";
import { gfm } from "micromark-extension-gfm";
import { toHast } from "mdast-util-to-hast";
import { sanitize } from "hast-util-sanitize";
import { toHtml } from "hast-util-to-html";
import type { Root, Image, PhrasingContent, RootContent, BlockContent } from "mdast";

export function parseMarkdown(source: string) {
  return fromMarkdown(source, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] });
}

export function safeUrl(value: string, image = false): boolean {
  if (!value.trim() || /[\u0000-\u001f\\]/.test(value)) return false;
  try {
    const url = new URL(value, "https://example.invalid/");
    return ["http:", "https:"].includes(url.protocol) || (!image && url.protocol === "mailto:");
  } catch {
    return false;
  }
}

function validWidth(width: string) {
  return /^(?:[1-9]\d{0,3}|[1-9]\d?%|100%)$/.test(width);
}

const attrs: Record<string, string[]> = {
  a: ["href", "title"], img: ["src", "alt", "title", "width"], ol: ["start"],
  p: [], div: [], span: [], br: [], hr: [], b: [], i: [], em: [], strong: [], strike: [],
  del: [], s: [], u: [], h1: [], h2: [], h3: [], h4: [], h5: [], h6: [], blockquote: [],
  ul: [], li: [], code: [], pre: [], table: [], tr: [], td: [], th: [], tbody: [], thead: [],
};

// Never mount source markup. Only copy a small document vocabulary out of an inert template.
export function documentFragment(source: string) {
  const template = document.createElement("template");
  template.innerHTML = source;
  let compatible = !/<!(?:doctype|--)|<\/?(?:html|head|body)\b/i.test(source);
  const inert = template.content.ownerDocument;
  const fragment = inert.createDocumentFragment();
  function copy(parent: Node, node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(inert.createTextNode(node.textContent ?? ""));
      return;
    }
    if (!(node instanceof Element) || node.namespaceURI !== "http://www.w3.org/1999/xhtml") {
      compatible = false;
      return;
    }
    const tag = node.localName;
    if (!Object.hasOwn(attrs, tag)) {
      compatible = false;
      if (!["script", "style", "iframe", "object", "template", "noscript"].includes(tag)) {
        node.childNodes.forEach(child => copy(parent, child));
      }
      return;
    }
    const el = inert.createElement(tag);
    for (const { name, value } of Array.from(node.attributes)) {
      if (!attrs[tag].includes(name) ||
          (name === "width" && !validWidth(value)) ||
          (name === "src" && !safeUrl(value, true)) ||
          (name === "href" && !safeUrl(value))) {
        compatible = false;
        continue;
      }
      el.setAttribute(name, value);
    }
    node.childNodes.forEach(child => copy(el, child));
    parent.appendChild(el);
  }
  template.content.childNodes.forEach(node => copy(fragment, node));
  return { fragment, compatible };
}

// Recognize only a complete, quoted image tag. Markdown does not otherwise
// enable raw HTML. Decode entities before validating the destination.
function readImage(value: string): Image | null {
  const match = /^<img\s+([\s\S]*?)\s*\/?\s*>$/i.exec(value);
  if (!match) return null;
  const fields = new Map<string, string>();
  const attr = /\s*(src|alt|title|width)\s*=\s*(?:"([^"]*)"|'([^']*)')/iy;
  let offset = 0;
  while (offset < match[1].length) {
    const pair = attr.exec(match[1]);
    if (!pair) return null;
    const name = pair[1].toLowerCase();
    if (fields.has(name)) return null;
    const decoded = (pair[2] ?? pair[3]).replace(/&(?:#\d+|#x[\da-f]+|[a-z\d]+);/gi, ref => decodeString(ref));
    fields.set(name, decoded);
    offset = attr.lastIndex;
  }
  const url = fields.get("src");
  const width = fields.get("width");
  if (!url || !safeUrl(url, true) || (width !== undefined && !validWidth(width))) return null;
  return {
    type: "image", url, alt: fields.get("alt") ?? "", title: fields.get("title") ?? null,
    data: { hProperties: width ? { width } : {} },
  };
}

export function sizedImages() {
  return (root: Root) => {
    function walk(node: RootContent | Root) {
      if (!("children" in node)) return;
      node.children.forEach((child, index) => {
        if (child.type !== "html" || !/^<img\b/i.test(child.value)) {
          walk(child);
          return;
        }
        const image = readImage(child.value);
        if (!image) return;
        image.position = child.position;
        node.children[index] = node.type === "root" || node.type === "blockquote" || node.type === "listItem"
          ? { type: "paragraph", children: [image], position: child.position } : image;
      });
    }
    walk(root);
  };
}

export function editableMarkdown(source: string) {
  const tree = parseMarkdown(source);
  sizedImages()(tree);
  // Non-visual syntax must never silently disappear during a visual edit.
  function supported(node: RootContent | Root): boolean {
    if (["html", "definition", "footnoteReference", "footnoteDefinition", "imageReference", "linkReference"].includes(node.type)) return false;
    if (node.type === "image" || node.type === "link") {
      if (!safeUrl(node.url, node.type === "image")) return false;
    }
    return !("children" in node) || node.children.every(supported);
  }
  return !/^(?:---|\+\+\+)\r?\n/.test(source) && supported(tree);
}

export function markdownImage(url: string, alt: string, title: string | null, width: string | null): PhrasingContent {
  if (!safeUrl(url, true)) return { type: "text", value: alt };
  if (!width || !validWidth(width)) return { type: "image", url, alt, title };
  const value = toHtml({
    type: "element", tagName: "img", children: [],
    properties: { src: url, alt, title: title ?? undefined, width },
  });
  return { type: "html", value };
}

function inline(node: Node): PhrasingContent[] {
  const children = (): PhrasingContent[] => Array.from(node.childNodes).flatMap(inline);
  if (node.nodeType === Node.TEXT_NODE) return [{ type: "text", value: node.textContent ?? "" }];
  if (!(node instanceof HTMLElement)) return [];
  switch (node.localName) {
    case "br": return node.nextSibling ? [{ type: "break" }] : [];
    case "strong": case "b": return [{ type: "strong", children: children() }];
    case "em": case "i": return [{ type: "emphasis", children: children() }];
    case "del": case "strike": case "s": return [{ type: "delete", children: children() }];
    case "code": return [{ type: "inlineCode", value: node.textContent ?? "" }];
    case "img": return [markdownImage(
      node.getAttribute("src") ?? "", node.getAttribute("alt") ?? "",
      node.getAttribute("title"), node.getAttribute("width"),
    )];
    case "a": {
      const url = node.getAttribute("href") ?? "";
      return safeUrl(url) ? [{ type: "link", url, title: node.getAttribute("title"), children: children() }] : children();
    }
    default: return children();
  }
}

function blocks(parent: ParentNode): BlockContent[] {
  const result: BlockContent[] = [];
  let run: PhrasingContent[] = [];
  function flush() {
    if (run.length && !(run.length === 1 && run[0].type === "text" && !run[0].value.trim())) {
      result.push({ type: "paragraph", children: run });
    }
    run = [];
  }
  for (const node of parent.childNodes) {
    if (!(node instanceof HTMLElement) || !/^(p|div|h[1-6]|blockquote|ul|ol|pre|hr|table)$/.test(node.localName)) {
      run.push(...inline(node));
      continue;
    }
    flush();
    switch (node.localName) {
      case "hr": result.push({ type: "thematicBreak" }); break;
      case "blockquote": result.push({ type: "blockquote", children: blocks(node) }); break;
      case "ul": case "ol":
        result.push({
          type: "list", ordered: node.localName === "ol", start: Number(node.getAttribute("start")) || 1,
          spread: false,
          children: Array.from(node.children).map(li => ({
            type: "listItem", spread: false, checked: li.querySelector<HTMLInputElement>(":scope > input, :scope > p > input")?.checked,
            children: blocks(li),
          })),
        });
        break;
      case "pre":
        result.push({ type: "code", lang: node.querySelector("code")?.className.replace(/^language-/, ""),
          value: (node.textContent ?? "").replace(/\n$/, "") });
        break;
      case "table": {
        const rows = Array.from((node as HTMLTableElement).rows);
        result.push({
          type: "table",
          align: Array.from(rows[0]?.cells ?? []).map(cell => {
            const align = cell.getAttribute("align");
            return align === "left" || align === "center" || align === "right" ? align : null;
          }),
          children: rows.map(row => ({
            type: "tableRow", children: Array.from(row.cells).map(cell => ({
              type: "tableCell", children: Array.from(cell.childNodes).flatMap(inline),
            })),
          })),
        });
        break;
      }
      case "div": case "p": result.push(...blocks(node)); break;
      default:
        result.push({ type: "heading", depth: Number(node.localName[1]) as 1|2|3|4|5|6,
          children: Array.from(node.childNodes).flatMap(inline) });
    }
  }
  flush();
  return result;
}

export function writeMarkdown(root: Root) {
  return toMarkdown(root, { extensions: [gfmToMarkdown() as Options], bullet: "-", emphasis: "*", strong: "*" });
}

// Keep each untouched block byte-for-byte, including fence info, spacing and list markers.
export function mountMarkdown(editor: HTMLElement, source: string) {
  const tree = parseMarkdown(source);
  sizedImages()(tree);
  const original = new Map<Node, { html: string; source: string; before: string }>();
  let end = 0;
  for (const block of tree.children) {
    const start = block.position?.start.offset ?? end;
    const stop = block.position?.end.offset ?? source.length;
    const template = document.createElement("template");
    template.innerHTML = toHtml(sanitize(toHast(block)));
    const el = template.content.firstElementChild;
    if (!el) continue;
    editor.append(el);
    original.set(el, { html: el.outerHTML, source: source.slice(start, stop), before: source.slice(end, start) });
    end = stop;
  }
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const originalHtml = editor.innerHTML;
  return () => {
    if (editor.innerHTML === originalHtml) return source;
    let output = "";
    const group = document.createDocumentFragment();
    function flush() {
      if (!group.childNodes.length) return;
      const markdown = writeMarkdown({ type: "root", children: blocks(group) }).replace(/\n$/, "").replace(/\n/g, newline);
      if (markdown) output += (output ? newline + newline : "") + markdown;
      group.replaceChildren();
    }
    for (const child of editor.childNodes) {
      const saved = original.get(child);
      if (saved && child instanceof Element && child.outerHTML === saved.html) {
        flush();
        output += (output ? saved.before || newline + newline : "") + saved.source;
      } else {
        group.append(child.cloneNode(true));
      }
    }
    flush();
    if (!output) return "";
    const prefix = source.slice(0, tree.children[0]?.position?.start.offset ?? 0);
    return prefix + output + source.slice(end);
  };
}
