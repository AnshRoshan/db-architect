import { act, useEffect } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMotionPreference } from "../src/components/use-motion-preference";

function View({ onRender }: { onRender?: (reduced: boolean) => void }) {
  const reduced = useMotionPreference();
  useEffect(() => { onRender?.(reduced); }, [onRender, reduced]);
  return reduced ? <span>Static diagram</span> : <div>Animated diagram</div>;
}

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(() => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe("motion preference during hydration", () => {
  it.each([true, false])("hydrates the same static view for reduced=%s, then tracks changes", async initial => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let matches = initial;
    const events = new EventTarget();
    const media = {
      get matches() { return matches; },
      addEventListener: vi.fn(events.addEventListener.bind(events)),
      removeEventListener: vi.fn(events.removeEventListener.bind(events)),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => media));
    const container = document.createElement("div");
    container.innerHTML = renderToString(<View />);
    expect(container.innerHTML).toBe("<span>Static diagram</span>");
    const firstNode = container.firstChild;
    const error = vi.fn();
    const render = vi.fn();
    await act(() => { root = hydrateRoot(container, <View onRender={render} />, { onRecoverableError: error }); });
    expect(error).not.toHaveBeenCalled();
    expect(render.mock.calls[0]).toEqual([true]);
    expect(container.textContent).toBe(initial ? "Static diagram" : "Animated diagram");
    if (initial) expect(container.firstChild).toBe(firstNode);
    await act(() => { matches = !initial; events.dispatchEvent(new Event("change")); });
    expect(container.textContent).toBe(initial ? "Animated diagram" : "Static diagram");
    await act(() => root!.unmount());
    root = undefined;
    expect(media.removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });
});
