import { useEffect, useState } from "react";
import {
  emptyTrail, forgetPlace, samePlace, saveLocation, stepTrail, visitPlace,
  type Place, type SavedLocation,
} from "@/lib/location";

const empty = { local: emptyTrail, objects: emptyTrail, recent: [] as Place[] };

export function useLocationHistory({
  ready, suppress, location, available, open,
}: {
  ready: boolean;
  suppress: boolean;
  location: SavedLocation;
  available: (place: Place) => boolean;
  open: (place: Place) => void;
}) {
  const [history, setHistory] = useState(empty);
  const { view, connectionId, bucket, prefix, localSpaceId, localSubpath } = location;
  useEffect(() => {
    if (!ready) {
      setHistory(empty);
      return;
    }
    if (suppress || (view === "local" && !localSpaceId)) return;
    saveLocation({ view, connectionId, bucket, prefix, localSpaceId, localSubpath });
    const place: Place | null = view === "local" && localSpaceId
      ? { view, spaceId: localSpaceId, subpath: localSubpath ?? "" }
      : view === "objects" && connectionId ? { view, connectionId, bucket, prefix } : null;
    if (!place) return;
    setHistory(previous => {
      const trail = visitPlace(previous[place.view], place);
      if (previous[place.view] === trail && samePlace(previous.recent[0], place)) return previous;
      return {
        ...previous,
        [place.view]: trail,
        recent: [place, ...previous.recent.filter(entry => !samePlace(entry, place))].slice(0, 12),
      };
    });
  }, [ready, suppress, view, connectionId, bucket, prefix, localSpaceId, localSubpath]);

  const trail = view === "local" || view === "objects" ? history[view] : emptyTrail;
  function move(offset: -1 | 1) {
    const next = stepTrail(trail, offset, available);
    if (!next) return;
    return () => {
      if (suppress) return;
      setHistory(previous => ({ ...previous, [view]: next }));
      open(next.entries[next.cursor]!);
    };
  }
  function forget(place: Place) {
    setHistory(previous => ({
      ...previous,
      [place.view]: forgetPlace(previous[place.view], place),
      recent: previous.recent.filter(entry => !samePlace(entry, place)),
    }));
  }
  return {
    back: move(-1), forward: move(1), forget,
    recent: history.recent.filter(place =>
      available(place) && !samePlace(trail.entries[trail.cursor], place) &&
      (place.view === "local" ? place.subpath : place.prefix)
    ).slice(0, 5),
  };
}
