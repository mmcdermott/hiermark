import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

export const brokenImageKey = new PluginKey("hiermarkBrokenImage");

const BROKEN = "hiermark-image-broken";

/**
 * A placeholder for an image that failed to load. The resizable image view
 * keeps its container hidden until the image has loaded, so a dead URL left a
 * blank gap that could not even be clicked. On `error` the container is shown
 * and marked `hiermark-image-broken`, with the alt text (or a generic note) in
 * `data-hiermark-broken-label` for the stylesheet to draw and the URL as its
 * tooltip; clicking it opens the image editor as for any image. A later
 * successful load (the source was fixed) clears the mark.
 */
export const BrokenImage = Extension.create({
  name: "hiermarkBrokenImage",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: brokenImageKey,
        view(view) {
          const holderOf = (img: HTMLImageElement): HTMLElement =>
            img.closest<HTMLElement>("[data-resize-container]") ?? img;
          const onError = (event: Event) => {
            const img = event.target;
            if (
              !(img instanceof HTMLImageElement) ||
              img.classList.contains("ProseMirror-separator")
            ) {
              return;
            }
            const holder = holderOf(img);
            const alt = img.getAttribute("alt")?.trim();
            holder.classList.add(BROKEN);
            holder.setAttribute(
              "data-hiermark-broken-label",
              alt ? `Image not available: ${alt}` : "Image not available",
            );
            holder.title = img.getAttribute("src") ?? "";
            holder.style.visibility = "";
            holder.style.pointerEvents = "";
          };
          const onLoad = (event: Event) => {
            const img = event.target;
            if (!(img instanceof HTMLImageElement)) return;
            const holder = holderOf(img);
            if (!holder.classList.contains(BROKEN)) return;
            holder.classList.remove(BROKEN);
            holder.removeAttribute("data-hiermark-broken-label");
            holder.removeAttribute("title");
          };
          // `error` and `load` do not bubble: listen in the capture phase.
          view.dom.addEventListener("error", onError, true);
          view.dom.addEventListener("load", onLoad, true);
          return {
            destroy() {
              view.dom.removeEventListener("error", onError, true);
              view.dom.removeEventListener("load", onLoad, true);
            },
          };
        },
      }),
    ];
  },
});
