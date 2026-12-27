import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  Bold, Heading1, Heading2, Italic, List, ListOrdered, Pilcrow, Quote,
  Redo2, RotateCcw, Strikethrough, Undo2, X,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useI18n } from "@/lib/i18n";
import { documentFragment, editableMarkdown, mountMarkdown } from "@/lib/richDocument";
import { ViewerTool } from "./TextViewer";

export function canEditRich(kind: string, source: string | null) {
  if (source === null) return false;
  if (kind === "html") return documentFragment(source).compatible;
  return kind === "markdown" && editableMarkdown(source);
}

type EditorProps = {
  kind: "markdown" | "html";
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
};

export function ImageSizing({ children, toolbar, onChange, disabled }: {
  children: ReactNode;
  toolbar?: ReactNode;
  onChange?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [image, select] = useState<HTMLImageElement | null>(null);
  const [width, setWidth] = useState(100);
  const slider = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (image) slider.current?.focus({ preventScroll: true });
  }, [image]);
  function resize(percent: number | null) {
    if (!image || disabled) return;
    if (percent === null) image.removeAttribute("width");
    else image.setAttribute("width", percent + "%");
    setWidth(percent ?? Math.round(100 * image.clientWidth / (image.parentElement?.clientWidth || 1)));
    onChange?.();
  }
  return (
    <div className="document-view relative flex h-full min-w-0 flex-col" onKeyDown={event => {
      if (image && event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        select(null);
      }
    }}>
      {(toolbar || image) && (
        <div className={toolbar
          ? "flex min-h-11 shrink-0 flex-wrap items-center justify-center gap-1 border-b border-border/60 px-2 py-1.5"
          : "glass-pill absolute top-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-lg px-2 py-1 text-nowrap"}>

          {image ? (
            <>
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                {t("图片宽度")}
                <input ref={slider} type="range" min={10} max={100} step={1} value={width} disabled={disabled}
                  className="w-24 accent-[var(--brand)] sm:w-40" aria-label={t("图片宽度")} onChange={e => resize(e.target.valueAsNumber)} />
                <span className="w-9 text-right font-mono tabular-nums">{width}%</span>
              </label>
              <ViewerTool compact label={t("原始尺寸")} disabled={disabled} onClick={() => resize(null)}><RotateCcw /></ViewerTool>
              <ViewerTool compact label={t("完成")} onClick={() => select(null)}><X /></ViewerTool>
            </>
          ) : toolbar}
        </div>
      )}
      <div className="min-h-0 min-w-0 flex-1" onClick={event => {
        if (event.target instanceof HTMLImageElement) {
          event.preventDefault();
          const img = event.target;
          select(img);
          setWidth(Math.min(100, Math.round(100 * img.clientWidth / (img.parentElement?.clientWidth || 1))));
        } else {
          select(null);
        }
      }}>
        {children}
      </div>
    </div>
  );
}

export function labelTables(parent: ParentNode) {
  for (const table of parent.querySelectorAll("table")) {
    const header = table.tHead?.rows[0];
    if (!header) continue;
    const labels = Array.from(header.cells, cell => cell.textContent?.trim() || "");
    for (const cell of table.querySelectorAll<HTMLTableCellElement>("tbody td")) {
      cell.dataset.label = labels[cell.cellIndex] || String(cell.cellIndex + 1);
    }
  }
}

export function HtmlPreview({ text }: { text: string }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { fragment } = documentFragment(text);
    for (const link of fragment.querySelectorAll("a")) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.removeAttribute("title");
    }
    for (const img of fragment.querySelectorAll("img")) {
      img.referrerPolicy = "no-referrer";
      img.removeAttribute("title");
    }
    labelTables(fragment);
    body.current?.replaceChildren(fragment);
  }, [text]);
  return (
    <ImageSizing>
      <ScrollArea className="h-full">
        <div className="markdown-preview" ref={body} />
      </ScrollArea>
    </ImageSizing>
  );
}

export function RichEditor({ kind, value, onChange, disabled }: EditorProps) {
  const { t } = useI18n();
  const editor = useRef<HTMLDivElement>(null);
  const serialize = useRef<() => string>(() => value);
  const initial = useRef(value);
  const [active, setActive] = useState<string[]>([]);
  // The browser owns the editing DOM (selection, undo history, IME). Only
  // initialize on mount. Switching documents or source mode remounts this view.
  useLayoutEffect(() => {
    const el = editor.current!;
    el.replaceChildren();
    if (kind === "markdown") {
      serialize.current = mountMarkdown(el, initial.current);
    } else {
      el.append(documentFragment(initial.current).fragment);
      const initialHtml = el.innerHTML;
      serialize.current = () => el.innerHTML === initialHtml ? initial.current : el.innerHTML;
    }
    if (!el.childNodes.length) el.innerHTML = "<p><br></p>";
    function selectionChanged() {
      let node = window.getSelection()?.anchorNode;
      if (!node || !el.contains(node)) return;
      const tags: string[] = [];
      while (node && node !== el) {
        tags.push(node.nodeName.toLowerCase());
        node = node.parentNode;
      }
      setActive(tags);
    }
    document.addEventListener("selectionchange", selectionChanged);
    return () => document.removeEventListener("selectionchange", selectionChanged);
  }, [kind]);

  function commit() {
    if (!disabled) onChange(serialize.current());
  }
  function command(name: string, argument?: string) {
    editor.current?.focus({ preventScroll: true });
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(name, false, argument);
  }
  const actions = [
    [t("撤销"), Undo2, "undo", ""],
    [t("重做"), Redo2, "redo", ""],
    [t("正文"), Pilcrow, "formatBlock", "p"],
    [t("一级标题"), Heading1, "formatBlock", "h1"],
    [t("二级标题"), Heading2, "formatBlock", "h2"],
    [t("加粗"), Bold, "bold", "b strong"],
    [t("斜体"), Italic, "italic", "i em"],
    [t("删除线"), Strikethrough, "strikeThrough", "strike s del"],
    [t("引用"), Quote, "formatBlock", "blockquote"],
    [t("无序列表"), List, "insertUnorderedList", "ul"],
    [t("有序列表"), ListOrdered, "insertOrderedList", "ol"],
  ] as const;
  return (
    <ImageSizing disabled={disabled} onChange={commit} toolbar={
      <div role="group" aria-label={t("文本格式")} className="flex flex-wrap items-center justify-center gap-0.5">
        {actions.map(([label, Icon, action, tags], i) => (
          <div className={i === 2 || i === 5 || i === 8 ? "ml-1 border-l border-border pl-1" : undefined} key={label}>
            <ViewerTool compact label={label} disabled={disabled}
              pressed={tags ? tags.split(" ").some(tag => active.includes(tag)) : undefined}
              onClick={() => command(action, action === "formatBlock" ? tags : undefined)}>
              <Icon />
            </ViewerTool>
          </div>
        ))}
      </div>
    }>
      <ScrollArea className="h-full">
        <div ref={editor} role="textbox" aria-label={t("编辑文件内容")} aria-multiline="true"
          className="markdown-preview min-h-full outline-none" contentEditable={!disabled} suppressContentEditableWarning
          onInput={commit} onDrop={e => e.preventDefault()}
          onKeyDown={event => {
            if (kind === "markdown" && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "u") {
              event.preventDefault();
            }
          }}
          onPaste={e => {
            e.preventDefault();
            const plain = e.clipboardData.getData("text/plain");
            if (plain) command("insertText", plain);
          }}
          onClick={event => {
            if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
          }}
        />
      </ScrollArea>
    </ImageSizing>
  );
}
