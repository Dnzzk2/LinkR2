import { useCallback, useEffect, useRef, useState, type ComponentProps, type RefObject } from "react";
import { cachedMediaUrl, mediaUrl } from "@/lib/media";

// Keep native lazy loading, decoding, seeking and image refs. Request grants
// only when tiles approach the viewport, including videos in a masonry wall.
function usePreviewMedia(resource: string, lazy: boolean, ref: RefObject<Element | null>) {
  const [result, setResult] = useState<{ resource: string; url: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const node = ref.current;
    const start = () => {
      void mediaUrl(resource).then(
        (url) => { if (!cancelled) setResult({ resource, url }); },
        () => { if (!cancelled) node?.dispatchEvent(new Event("error")); },
      );
    };
    let observer: IntersectionObserver | undefined;
    if (lazy && node && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer?.disconnect();
        start();
      }, { rootMargin: "240px" });
      observer.observe(node);
    } else {
      start();
    }
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [resource, lazy, ref]);
  return result?.resource === resource ? result.url : cachedMediaUrl(resource) ?? undefined;
}

export function PreviewImage({ src, ref, ...props }: Omit<ComponentProps<"img">, "src" | "ref"> & {
  src: string;
  ref?: RefObject<HTMLImageElement | null>;
}) {
  const node = useRef<HTMLImageElement>(null);
  const setRef = useCallback((image: HTMLImageElement | null) => {
    node.current = image;
    if (ref) ref.current = image;
  }, [ref]);
  const url = usePreviewMedia(src, props.loading === "lazy", node);
  return <img {...props} ref={setRef} src={url} />;
}

export function PreviewVideo({ src, ...props }: Omit<ComponentProps<"video">, "src" | "ref"> & { src: string }) {
  const node = useRef<HTMLVideoElement>(null);
  const url = usePreviewMedia(src, true, node);
  return <video {...props} ref={node} src={url} />;
}
