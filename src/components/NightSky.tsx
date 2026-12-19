import { useEffect, useState } from "react";

import { NIGHT_METEOR_EVENT } from "@/lib/nightSky";

/**
 * Dark-mode night atmosphere: one soft blue moonlight wash behind the glass
 * stage, plus a single meteor after a successful usage sync. No star field —
 * the glow is intentionally quiet so content contrast stays untouched.
 */
export function NightSky() {
  const [meteor, setMeteor] = useState(0);

  useEffect(() => {
    const fly = () => setMeteor((count) => count + 1);
    window.addEventListener(NIGHT_METEOR_EVENT, fly);
    return () => window.removeEventListener(NIGHT_METEOR_EVENT, fly);
  }, []);

  return (
    <div className="night-sky pointer-events-none absolute inset-0 z-0 overflow-hidden" aria-hidden="true">
      <div className="night-sky-glow" />
      {meteor > 0 ? (
        <span
          key={meteor}
          className="night-meteor"
          onAnimationEnd={() => setMeteor(0)}
        />
      ) : null}
    </div>
  );
}
