import { useEffect, useRef } from "preact/hooks";

// What is loading that the player waits for: a page about to open (router.ts), a spinner on screen,
// a file of the page. Background polls are not counted.
let running = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

/** Something started loading; returns its end, which counts once. */
export function begin(): () => void {
  running++;
  changed();
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    running--;
    changed();
  };
}

export function track<T>(p: Promise<T>): Promise<T> {
  const end = begin();
  p.then(end, end);
  return p;
}

/** One load often follows another at once: the bar waits this long before it fills. */
const SETTLE_MS = 100;
const FADE_MS = 400;

/** The bar across the top of the screen. */
export function LoadingBar() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let up = false;
    const show = (state: string) => void (el.dataset.state = state);
    const update = () => {
      if (running > 0) {
        clearTimeout(timer);
        timer = undefined;
        if (up) return;
        up = true;
        // From the left again, also while the last one fades.
        show("idle");
        void el.offsetWidth;
        show("run");
      } else if (up && timer === undefined) {
        timer = setTimeout(() => {
          up = false;
          show("done");
          timer = setTimeout(() => {
            timer = undefined;
            show("idle");
          }, FADE_MS);
        }, SETTLE_MS);
      }
    };
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
      clearTimeout(timer);
    };
  }, []);
  return <div class="loadbar" data-state="idle" ref={ref} aria-hidden="true"><i /></div>;
}
