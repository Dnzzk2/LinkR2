import audioDark from "@/assets/spacedrive-icons/Audio.webp";
import audioLight from "@/assets/spacedrive-icons/Audio_Light.webp";
import docDark from "@/assets/spacedrive-icons/Document.webp";
import docLight from "@/assets/spacedrive-icons/Document_Light.webp";
import docxDark from "@/assets/spacedrive-icons/Document_doc.webp";
import docxLight from "@/assets/spacedrive-icons/Document_doc_Light.webp";
import pdfDark from "@/assets/spacedrive-icons/Document_pdf.webp";
import pdfLight from "@/assets/spacedrive-icons/Document_pdf_Light.webp";
import xlsDark from "@/assets/spacedrive-icons/Document_xls.webp";
import xlsLight from "@/assets/spacedrive-icons/Document_xls_Light.webp";
import imageDark from "@/assets/spacedrive-icons/Image.webp";
import imageLight from "@/assets/spacedrive-icons/Image_Light.webp";
import videoDark from "@/assets/spacedrive-icons/Video.webp";
import videoLight from "@/assets/spacedrive-icons/Video_Light.webp";
import { extensionOf, fileKind } from "@/lib/format";

export type SpacedriveIconPair = {
  light: string;
  dark: string;
  /** True when the generic Document icon is used (safe for code language badge overlay). */
  isGenericDoc: boolean;
};

/** Resolve Spacedrive's official Apache-2.0 light/dark 3D webp icon pair for a file name. */
export function resolveSpacedriveIcon(name: string): SpacedriveIconPair {
  const kind = fileKind(name);
  const ext = extensionOf(name);

  if (kind === "image") {
    return { light: imageLight, dark: imageDark, isGenericDoc: false };
  }
  if (kind === "video") {
    return { light: videoLight, dark: videoDark, isGenericDoc: false };
  }
  if (kind === "audio") {
    return { light: audioLight, dark: audioDark, isGenericDoc: false };
  }
  if (kind === "pdf") {
    return { light: pdfLight, dark: pdfDark, isGenericDoc: false };
  }
  if (kind === "docx" || ext === "doc") {
    return { light: docxLight, dark: docxDark, isGenericDoc: false };
  }
  if (kind === "xlsx" || kind === "csv") {
    return { light: xlsLight, dark: xlsDark, isGenericDoc: false };
  }
  return { light: docLight, dark: docDark, isGenericDoc: true };
}
