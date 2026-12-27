import { useEffect, useState, type RefObject } from "react";

/** Observe only rows that need local or cloud verification. An item rendered
 * in overscan, filtered out, or mounted in an offscreen folder costs no HEAD. */
export function useVisibleLocalFiles(
  canvas: RefObject<HTMLDivElement | null>, directory: object, ready: boolean,
) {
  const [paths, setPaths] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const root = canvas.current;
    setPaths(new Set());
    if (!root || !ready || typeof IntersectionObserver === "undefined") return;
    const elements = new Map<Element, string>();
    const visible = new Set<Element>();
    let frame = 0;
    function schedule() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = new Set<string>();
        for (const node of visible) {
          const path = elements.get(node);
          if (path) next.add(path);
        }
        setPaths(previous =>
          previous.size === next.size && [...next].every(path => previous.has(path)) ? previous : next,
        );
      });
    }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRatio > 0 && elements.has(entry.target)) {
          visible.add(entry.target);
        } else {
          visible.delete(entry.target);
        }
      }
      schedule();
    }, { threshold: [0, 0.001] });

    function track(node: Element) {
      const path = node.getAttribute("data-local-check");
      if (path && root?.contains(node)) {
        elements.set(node, path);
        observer.observe(node);
      } else if (elements.delete(node)) {
        visible.delete(node);
        observer.unobserve(node);
      }
    }
    function walk(node: Node) {
      if (!(node instanceof Element)) return;
      if (node.hasAttribute("data-local-check")) track(node);
      node.querySelectorAll("[data-local-check]").forEach(track);
    }
    walk(root);
    const changes = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes") track(record.target as Element);
        else {
          record.removedNodes.forEach(walk);
          record.addedNodes.forEach(walk);
        }
      }
      schedule();
    });
    changes.observe(root, { childList: true, subtree: true, attributeFilter: ["data-local-check"] });
    return () => {
      changes.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [canvas, directory, ready]);
  return paths;
}
