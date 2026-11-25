import { useI18n } from "@/lib/i18n";

export function HtmlPreview({ text }: { text: string }) {
  const { t } = useI18n();
  return (
    <iframe
      className="h-[65vh] w-full border-0 bg-white"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={text}
      aria-label={t("HTML 预览")}
    />
  );
}
