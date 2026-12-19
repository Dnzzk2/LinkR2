import { createFileTreeIconResolver, getBuiltInSpriteSheet } from "@pierre/trees";

import { cn } from "@/lib/utils";
import { fileKind } from "@/lib/format";
import { AudioIcon, PdfIcon, VideoIcon } from "./Icons";

const FILE_ICON_RESOLVER = createFileTreeIconResolver({ set: "complete", colored: true });
const FILE_ICON_SPRITE = getBuiltInSpriteSheet("complete");

/**
 * File-type icon from @pierre/trees (Pierre VS Code Icons, MIT). The sprite is
 * mounted once by <FileTypeIconSprite />. Types outside the dev-oriented set
 * keep LinkR2's existing media/PDF glyphs so they do not fall back to a
 * generic page icon.
 */
export function FileTypeIcon({
  name,
  size = 16,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const icon = FILE_ICON_RESOLVER.resolveIcon("file-tree-icon-file", name);

  if (icon.token === "default") {
    const kind = fileKind(name);
    if (kind === "video") return <VideoIcon size={size} className={cn("shrink-0", className)} />;
    if (kind === "audio") return <AudioIcon size={size} className={cn("shrink-0", className)} />;
    if (kind === "pdf") return <PdfIcon size={size} className={cn("shrink-0", className)} />;
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={icon.viewBox ?? "0 0 16 16"}
      data-icon-token={icon.token}
      className={cn("file-type-icon shrink-0", className)}
      aria-hidden="true"
      focusable="false"
    >
      <use href={`#${icon.name}`} />
    </svg>
  );
}

/** One hidden copy of the 49KB sprite; <use> references resolve document-wide. */
export function FileTypeIconSprite() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute h-0 w-0 overflow-hidden"
      dangerouslySetInnerHTML={{ __html: FILE_ICON_SPRITE }}
    />
  );
}
