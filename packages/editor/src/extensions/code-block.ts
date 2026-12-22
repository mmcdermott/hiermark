import { CodeBlockLowlight } from "@tiptap/extension-code-block-lowlight";
import { Plugin } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { common, createLowlight } from "lowlight";

import { diffDocs } from "./doc-diff";

/**
 * A lowlight instance preloaded with highlight.js' "common" grammar set (~35
 * widely used languages: js/ts, python, rust, go, json, bash, css, html, sql,
 * yaml, markdown, …). Shared across every editor so the grammars load once.
 */
export const hiermarkLowlight = createLowlight(common);

interface LowlightInstance {
  listLanguages: () => string[];
}

const PRETTY: Record<string, string> = {
  "": "plain text",
  js: "javascript",
  ts: "typescript",
  py: "python",
  sh: "bash",
  yml: "yaml",
  md: "markdown",
};

function prettyLang(lang: string): string {
  return PRETTY[lang] ?? lang;
}

/**
 * The Hiermark code block: {@link CodeBlockLowlight} (syntax highlighting via
 * highlight.js when the fence carries a language) plus a vanilla node view that
 * adds a header with a language picker and a copy-to-clipboard button.
 *
 * The view keeps the `<pre><code>` content element as `contentDOM` so both the
 * lowlight highlight decorations and the block gutter widget (placed just inside
 * the node) keep working, and mirrors the block-id / language attributes onto
 * the wrapper so the canvas connectors and CSS still resolve the block.
 */
export const HiermarkCodeBlock = CodeBlockLowlight.extend({
  // The stock renderer always fences with three backticks, so a block whose
  // text contains a ``` line (a markdown example) closed early and split apart
  // on the next load. Fence with one more backtick than the longest run inside.
  renderMarkdown: (node, h) => {
    const language = (node.attrs?.language as string | null) || "";
    const body = node.content ? h.renderChildren(node.content) : "";
    const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(Math.max(3, longest + 1));
    return `${fence}${language}\n${body}\n${fence}`;
  },

  // The stock highlight plugin walks the whole document twice on EVERY
  // transaction (caret moves included) to decide whether to highlight again.
  // When the change provably involves no code block — the caret is outside one
  // before and after, and none is in the changed range — its answer is always
  // "keep the decorations, moved", so give that answer without the walks.
  addProseMirrorPlugins() {
    const name = this.name;
    return (this.parent?.() ?? []).map((plugin) => {
      const state = plugin.spec.state;
      if (!state) return plugin;
      return new Plugin<DecorationSet>({
        ...plugin.spec,
        state: {
          ...state,
          apply(tr, value: DecorationSet, oldState, newState) {
            if (!tr.docChanged) return value;
            const diff = diffDocs(tr.before, tr.doc);
            let code = !diff;
            const check = (node: { type: { name: string } }) => {
              if (node.type.name === name) code = true;
            };
            check(oldState.selection.$head.parent);
            check(newState.selection.$head.parent);
            if (!code) tr.before.nodesBetween(diff!.from, diff!.oldTo, check);
            if (!code) tr.doc.nodesBetween(diff!.from, diff!.newTo, check);
            return code
              ? (state.apply.call(plugin, tr, value, oldState, newState) as DecorationSet)
              : value.map(diff!.mapping, tr.doc);
          },
        },
      });
    });
  },

  addNodeView() {
    // Derive the picker from the *configured* lowlight instance, so a host that
    // registers extra grammars (e.g. `createLowlight(all)`) gets them in the menu.
    const lowlight = (this.options.lowlight as LowlightInstance | undefined) ?? hiermarkLowlight;
    const pickerLanguages = ["", ...lowlight.listLanguages().sort()];

    return ({ node, editor, getPos }) => {
      let current = node;
      let wrapped = false;

      const dom = document.createElement("div");
      dom.className = "hiermark-code-block";

      const header = document.createElement("div");
      header.className = "hiermark-code-block-header";
      header.contentEditable = "false";

      const select = document.createElement("select");
      select.className = "hiermark-code-lang";
      select.setAttribute("aria-label", "Code language");
      for (const lang of pickerLanguages) {
        const opt = document.createElement("option");
        opt.value = lang;
        opt.textContent = prettyLang(lang);
        select.append(opt);
      }
      select.value = (node.attrs.language as string) || "";
      select.disabled = !editor.isEditable;
      select.addEventListener("change", () => {
        if (typeof getPos !== "function") return;
        const pos = getPos();
        if (pos == null) return;
        editor
          .chain()
          .focus(undefined, { scrollIntoView: false })
          .command(({ tr }) => {
            tr.setNodeAttribute(pos, "language", select.value || null);
            return true;
          })
          .run();
      });

      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "hiermark-code-copy";
      copy.textContent = "Copy";
      let copyTimer: ReturnType<typeof setTimeout> | undefined;
      copy.addEventListener("click", () => {
        const text = current.textContent;
        const flash = (label: string) => {
          copy.textContent = label;
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            copy.textContent = "Copy";
          }, 1400);
        };
        const clipboard = navigator.clipboard;
        if (clipboard?.writeText) {
          clipboard.writeText(text).then(
            () => flash("Copied!"),
            () => flash("Press ⌘C"),
          );
        } else {
          flash("Press ⌘C");
        }
      });

      // Soft-wrap toggle (view-local — long lines wrap instead of scrolling).
      const wrap = document.createElement("button");
      wrap.type = "button";
      wrap.className = "hiermark-code-wrap";
      // A word, not a glyph: "↵" alone did not say what the control does.
      wrap.title = "Wrap long lines instead of scrolling";
      wrap.setAttribute("aria-label", "Wrap long lines");
      wrap.setAttribute("aria-pressed", "false");
      wrap.textContent = "Wrap";
      wrap.addEventListener("click", () => {
        wrapped = !wrapped;
        dom.setAttribute("data-wrap", String(wrapped));
        wrap.setAttribute("aria-pressed", String(wrapped));
      });

      header.append(select, wrap, copy);
      // Stop a click on the bare chrome from moving the editor selection into the
      // block — but DON'T preventDefault on the interactive controls themselves,
      // or the native <select> dropdown never opens and the button can't focus.
      header.addEventListener("mousedown", (e) => {
        const t = e.target as Node;
        if (select.contains(t) || copy.contains(t) || wrap.contains(t)) return;
        e.preventDefault();
      });

      const pre = document.createElement("pre");
      const code = document.createElement("code");
      const applyLang = (n: typeof node) => {
        const lang = (n.attrs.language as string) || "";
        code.className = lang ? `language-${lang}` : "";
        dom.setAttribute("data-language", lang);
        if (select.value !== lang) select.value = lang;
      };
      const applyBlockId = (n: typeof node) => {
        const id = n.attrs.dataBlockId as string | null;
        if (id) dom.setAttribute("data-block-id", id);
        else dom.removeAttribute("data-block-id");
      };
      applyLang(node);
      applyBlockId(node);
      pre.append(code);
      dom.append(header, pre);

      return {
        dom,
        contentDOM: code,
        update(updated) {
          if (updated.type !== current.type) return false;
          current = updated;
          applyLang(updated);
          applyBlockId(updated);
          select.disabled = !editor.isEditable;
          return true;
        },
        destroy() {
          if (copyTimer) clearTimeout(copyTimer);
        },
        // Let ProseMirror own everything inside the content; only ignore mutations
        // in our chrome (the header is contentEditable=false so PM already skips it).
        ignoreMutation(mutation) {
          // Our own view-local attributes on the wrapper (`data-wrap`): without
          // this ProseMirror redrew the block for them, which reset the wrap
          // toggle the moment it was pressed.
          if (mutation.type === "attributes" && mutation.target === dom) return true;
          return !code.contains(mutation.target) && header.contains(mutation.target);
        },
      };
    };
  },
}).configure({ lowlight: hiermarkLowlight });
