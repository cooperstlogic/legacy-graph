import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/common/prosemirror.css";
import "@milkdown/crepe/theme/common/block-edit.css";
import "@milkdown/crepe/theme/common/cursor.css";
import "@milkdown/crepe/theme/common/image-block.css";
import "@milkdown/crepe/theme/common/link-tooltip.css";
import "@milkdown/crepe/theme/common/list-item.css";
import "@milkdown/crepe/theme/common/table.css";
import "@milkdown/crepe/theme/common/toolbar.css";
import "@milkdown/crepe/theme/frame.css";
import "./MilkdownEditor.css";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Crepe, CrepeFeature } from "@milkdown/crepe";
import { editorViewCtx, prosePluginsCtx } from "@milkdown/core";
import { replaceAll } from "@milkdown/utils";
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import { createPortal } from "react-dom";
import { MentionPopup, type MentionAnchor } from "./MentionPopup";
import { MentionList } from "./MentionList";
import type { MentionListHandle } from "./MentionList";
import type { SlimPersonSummary } from "@/shared/api/people";
import { PersonHoverCard } from "@/shared/components/PersonHoverCard";
import { safeImageSrc } from "@/shared/lib/safeUrl";
import { PRIVATE_PERSON_ID, PRIVATE_PERSON_NAME, isPrivatePlaceholder } from "@/shared/lib/privacy";

// ── Types ────────────────────────────────────────────────────────────────────

interface MentionPluginState {
  active: boolean;
  query: string;
  from: number;
  to: number;
}

interface MentionUIState extends MentionPluginState {
  rect: MentionAnchor | null;
}

export interface MilkdownEditorProps {
  /** Read only when the editor mounts: mount it once the text is there, and give it a new key to
   *  show another, or use `replaceText`. */
  content: string;
  onChange: (md: string) => void;
  onImageUpload?: (file: File) => Promise<string>;
  onMentionClick?: (personId: string) => void;
  className?: string;
  readOnly?: boolean;
  enableMentions?: boolean;
  ref?: Ref<MilkdownEditorHandle>;
}

export interface MilkdownEditorHandle {
  /**
   * The editor's current markdown. `onChange` is debounced by Milkdown, so
   * anything that saves must read this instead of state fed by `onChange`,
   * or edits made in the last moments before saving are lost. Null until
   * the editor has initialised.
   */
  getMarkdown: () => string | null;
  /** Calls onChange now for anything typed that it hasn't been told of yet. */
  flush: () => void;
  /** Shows another text, as if the editor had been mounted with it: not reported as typed, and
   *  undo stops at it. Keeps the focus and the cursor's place. False when the editor isn't ready yet. */
  replaceText: (markdown: string) => boolean;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function getDisplayName(person: {
  names?: Array<{ first?: string; last?: string }>;
}): string {
  const n = person.names?.[0];
  return [n?.first, n?.last].filter(Boolean).join(" ") || "";
}

// ── Image insertion helper ────────────────────────────────────────────────────

/** Insert an uploaded image at `pos`. Prefers Crepe's `image-block` node
 *  (which has caption/resize UI) but falls back to inline `image` if absent. */
function insertImage(
  view: import("@milkdown/prose/view").EditorView,
  pos: number,
  src: string,
  alt: string,
) {
  // The editor may be gone by the time an upload ends
  if (view.isDestroyed) return;
  const { schema } = view.state;
  if (schema.nodes["image-block"]) {
    const node = schema.nodes["image-block"].createAndFill({ src, caption: "" });
    if (!node) return;
    // image-block is block-level: insert after the block containing `pos`
    const $pos = view.state.doc.resolve(pos);
    const insertAfter = $pos.depth >= 1 ? $pos.after(1) : pos;
    view.dispatch(view.state.tr.insert(insertAfter, node));
  } else {
    const node = schema.nodes.image?.createAndFill({ src, alt });
    if (node) view.dispatch(view.state.tr.insert(pos, node));
  }
}

/** The page has told the user of a failed upload; one it stopped itself is no error. */
function logUnlessStopped(error: unknown) {
  if (!(error instanceof DOMException && error.name === "AbortError")) console.error(error);
}

// ── Image drop/paste plugin ──────────────────────────────────────────────────

function makeImageDropPlugin(
  onImageUploadRef: React.MutableRefObject<((file: File) => Promise<string>) | undefined>,
): Plugin {
  return new Plugin({
    props: {
      handleDrop(view, event, _slice, moved) {
        if (moved) return false; // let ProseMirror handle internal content moves
        if (!(event instanceof DragEvent)) return false;
        const uploadFn = onImageUploadRef.current;
        if (!uploadFn) return false;
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
        if (images.length === 0) return false;

        const dropPos =
          view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
          view.state.selection.from;
        for (const file of images) {
          uploadFn(file)
            .then((filename) => {
              try {
                insertImage(view, dropPos, `/assets/${filename}`, file.name);
              } catch { /* ignore insertion errors */ }
            })
            .catch(logUnlessStopped);
        }
        return true;
      },
      handlePaste(view, event) {
        const uploadFn = onImageUploadRef.current;
        if (!uploadFn) return false;
        if (!(event instanceof ClipboardEvent)) return false;
        const files = event.clipboardData?.files;
        if (!files || files.length === 0) return false;
        const images = Array.from(files).filter((f) => f.type.startsWith("image/"));
        if (images.length === 0) return false;

        const pos = view.state.selection.from;
        for (const file of images) {
          uploadFn(file)
            .then((filename) => {
              try {
                insertImage(view, pos, `/assets/${filename}`, file.name);
              } catch { /* ignore insertion errors */ }
            })
            .catch(logUnlessStopped);
        }
        return true;
      },
    },
  });
}

// ── @mention trigger plugin ─────────────────────────────────────────────────

const MENTION_KEY = new PluginKey<MentionPluginState>("legacy_mention");

function makeMentionPlugin(
  onUpdate: React.MutableRefObject<(state: MentionUIState) => void>,
  onKeyDown: React.MutableRefObject<(key: string) => boolean>,
  isPerson: IsPerson,
): Plugin {
  return new Plugin<MentionPluginState>({
    key: MENTION_KEY,
    props: {
      handleKeyDown(view, event) {
        const s = MENTION_KEY.getState(view.state);
        if (!s?.active) return false;
        if (["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(event.key)) {
          return onKeyDown.current(event.key);
        }
        return false;
      },
    },
    state: {
      init: () => ({ active: false, query: "", from: 0, to: 0 }),
      apply(tr): MentionPluginState {
        if (!tr.selection.empty)
          return { active: false, query: "", from: 0, to: 0 };
        const { $from } = tr.selection;
        const textBefore = $from.parent.textBetween(
          Math.max(0, $from.parentOffset - 40),
          $from.parentOffset,
        );
        // Allow spaces within the query so multi-word names like "Alma Beatrix Fenwick" work.
        // Require at least one non-space char after @ to avoid triggering on "@ ".
        const m = /(?<![a-zA-Z0-9])@([a-zA-Z0-9_-][a-zA-Z0-9_\- ]*)$/.exec(textBefore);
        // Text after a person already picked is not a search for another
        const picked = m && /^N_[a-zA-Z0-9_-]+/.exec(m[1]);
        if (m && !(picked && isPerson(picked[0]))) {
          return {
            active: true,
            query: m[1],
            from: $from.pos - m[0].length,
            to: $from.pos,
          };
        }
        return { active: false, query: "", from: 0, to: 0 };
      },
    },
    view() {
      return {
        update(view) {
          const s = MENTION_KEY.getState(view.state);
          if (!s) return;
          if (s.active) {
            try {
              const c = view.coordsAtPos(s.from);
              onUpdate.current({
                ...s,
                rect: { left: c.left, top: c.top, bottom: c.bottom },
              });
            } catch {
              onUpdate.current({
                active: false,
                query: "",
                from: 0,
                to: 0,
                rect: null,
              });
            }
          } else {
            onUpdate.current({
              active: false,
              query: "",
              from: 0,
              to: 0,
              rect: null,
            });
          }
        },
      };
    },
  });
}

// ── Mention backspace plugin ─────────────────────────────────────────────────
// When the cursor is immediately after a @N_xxx mention (stored as plain text),
// Backspace should delete the entire token at once rather than char-by-char.

function makeMentionBackspacePlugin(): Plugin {
  return new Plugin({
    props: {
      handleKeyDown(view, event) {
        if (event.key !== "Backspace") return false;
        if (!view.state.selection.empty) return false;
        const { $from } = view.state.selection;
        const textBefore = $from.parent.textBetween(
          Math.max(0, $from.parentOffset - 80),
          $from.parentOffset,
        );
        const m = /@N_[a-zA-Z0-9_-]+$/.exec(textBefore);
        if (!m) return false;
        const from = $from.pos - m[0].length;
        view.dispatch(view.state.tr.delete(from, $from.pos));
        return true;
      },
    },
  });
}

// ── Mention space plugin ─────────────────────────────────────────────────────
// A letter typed straight after a mention would become part of the person's ID, and an "@" would
// not start another: put a space before it. Picking a person adds none, so that a comma or a full
// stop can follow directly. The same for text that gets there in any other way (joinedMentions).

/** What can't directly follow a mention. */
const JOINS_MENTION = /^[a-zA-Z0-9_@-]/;

const mentionIdsIn = (markdown: string) =>
  new Set(Array.from(markdown.replace(/\\_/g, "_").matchAll(/@(N_[a-zA-Z0-9_-]+)/g), (m) => m[1]));

type IsPerson = (id: string) => boolean;
/** Where the mention ends that a composition started right after; null when there is none.
 *  "starting" until the first composed change: only that tells where the composition is, as the
 *  editor can still be unaware of a tap that just moved the cursor. */
type ComposedAfterRef = React.MutableRefObject<number | "starting" | null>;

/** The end of the known mention right before `pos`, if there is one: `pos` itself, or null. */
function mentionEndAt(doc: EditorState["doc"], pos: number, isPerson: IsPerson): number | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const before = $pos.parent.textBetween(Math.max(0, $pos.parentOffset - 200), $pos.parentOffset);
  const mention = /@(N_[a-zA-Z0-9_-]+)$/.exec(before);
  return mention && isPerson(mention[1]) ? pos : null;
}

/** Where text now directly follows a known mention and would become part of its ID. Either the
 *  mention ended there before these changes (text pasted or dropped after it, the next line joined
 *  to it, its space deleted), or it is the end of what they put in (a mention pasted before a word). */
function joinedMentions(transactions: readonly Transaction[], doc: EditorState["doc"], isPerson: IsPerson): number[] {
  const found = new Set<number>();
  transactions.forEach((tr, t) => {
    tr.mapping.maps.forEach((map, i) => {
      const check = (end: number, step: number) => {
        if (mentionEndAt(tr.docs[step] ?? tr.doc, end, isPerson) === null) return;
        let pos = tr.mapping.slice(step).map(end, -1);
        for (const later of transactions.slice(t + 1)) pos = later.mapping.map(pos, -1);
        const $pos = doc.resolve(pos);
        if (!$pos.parent.isTextblock || $pos.parentOffset === $pos.parent.content.size) return;
        // The mention may be gone too, or have changed
        const before = $pos.parent.textBetween(0, $pos.parentOffset, undefined, " ");
        if (/@N_[a-zA-Z0-9_-]+$/.test(before) && JOINS_MENTION.test(doc.textBetween(pos, pos + 1))) found.add(pos);
      };
      map.forEach((start, _end, newStart, newEnd) => {
        check(start, i);
        if (newEnd > newStart) check(newEnd, i + 1);
      });
    });
  });
  return [...found].sort((a, b) => b - a);
}

function makeMentionSpacePlugin(isPerson: IsPerson, addPeople: (ids: Set<string>) => void, composedAfterRef: ComposedAfterRef): Plugin {
  return new Plugin({
    appendTransaction(transactions, oldState, newState) {
      const changes = transactions.filter((tr) => tr.docChanged);
      if (composedAfterRef.current === "starting" && changes.length > 0) {
        let start: number | null = null;
        changes[0].mapping.maps[0].forEach((from) => { start ??= from; });
        composedAfterRef.current = start === null ? null : mentionEndAt(oldState.doc, start, isPerson);
      }
      // The place moves with the text
      for (const tr of changes) {
        if (typeof composedAfterRef.current === "number") composedAfterRef.current = tr.mapping.map(composedAfterRef.current, -1);
      }
      // Text being composed is dealt with at its end; undo and redo bring back what was there
      if (composedAfterRef.current !== null || changes.length === 0 || changes.some((tr) => tr.getMeta("history$"))) return null;
      const joined = joinedMentions(changes, newState.doc, isPerson);
      if (joined.length === 0) return null;
      const { tr, selection } = newState;
      for (const pos of joined) tr.insertText(" ", pos);
      // A cursor right after the mention stays there, so Backspace goes on to the mention. One that
      // was there before (the Delete key) goes past the space, so Delete goes on to the text
      const wasThere = oldState.selection.empty && oldState.selection.from === selection.from;
      if (selection.empty && !wasThere && joined.includes(selection.from)) {
        tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(selection.from, -1)), -1));
      }
      return tr;
    },
    props: {
      // Also what is dropped. Their names are only looked up later
      transformPasted(slice) {
        addPeople(mentionIdsIn(slice.content.textBetween(0, slice.content.size, "\n", " ")));
        return slice;
      },
      handleTextInput(view, from, to, text) {
        // Changing the text during a composition (a phone's keyboard) garbles it: wait for its end
        if (view.composing || !JOINS_MENTION.test(text)) return false;
        if (mentionEndAt(view.state.doc, from, isPerson) === null) return false;
        view.dispatch(view.state.tr.insertText(` ${text}`, from, to));
        return true;
      },
      handleDOMEvents: {
        compositionstart() {
          // Kept if the last one is still to be dealt with: words can follow each other quickly
          composedAfterRef.current ??= "starting";
          return false;
        },
        compositionend(view) {
          // Once ProseMirror has taken in the composed text
          setTimeout(() => { if (!view.isDestroyed) separateComposedText(view, composedAfterRef); }, 50);
          return false;
        },
      },
    },
  });
}

/** Puts the missing space between a mention and text composed straight after it, wherever the
 *  cursor has gone since. */
function separateComposedText(view: EditorView, composedAfterRef: ComposedAfterRef) {
  const pos = composedAfterRef.current;
  if (pos === null || view.composing) return;
  composedAfterRef.current = null;
  if (pos === "starting") return;
  const { doc } = view.state;
  if (pos >= doc.content.size) return;
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || $pos.parentOffset === $pos.parent.content.size) return;
  if (!JOINS_MENTION.test(doc.textBetween(pos, pos + 1))) return;
  // "Appended": undone together with the text before it, or undo would join them again
  view.dispatch(view.state.tr.insertText(" ", pos).setMeta("appendedTransaction", view.state.tr));
}

// ── Mention decoration plugin ────────────────────────────────────────────────

const DECOR_KEY = new PluginKey("mention_decor");

function makeMentionDecorPlugin(
  nameCacheRef: React.MutableRefObject<Map<string, string>>,
): Plugin {
  return new Plugin({
    key: DECOR_KEY,
    props: {
      decorations(state) {
        const decos: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (!node.isText || !node.text) return;
          const regex = /@(N_[a-zA-Z0-9_-]+)/g;
          let match;
          while ((match = regex.exec(node.text)) !== null) {
            try {
              const id = match[1];
              const name = nameCacheRef.current.get(id);
              const start = pos + match.index;
              const end = start + match[0].length;
              decos.push(
                Decoration.inline(start, end, {
                  nodeName: "span",
                  class: "mention-chip",
                  "data-mention-id": id,
                  ...(name ? { "data-mention-label": name } : {}),
                }),
              );
            } catch (e) {
              console.error("MILKDOWN ERROR Decoration.inline", e);
            }
          }
        });
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

// ── Mention hover card ────────────────────────────────────────────────────────

function MentionHoverCard({
  personId,
  rect,
  onMouseEnter,
  onMouseLeave,
}: {
  personId: string;
  rect: DOMRect;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  return createPortal(
    <div
      className="mention-hover-card w-64 rounded-lg border bg-popover p-3 shadow-md text-popover-foreground"
      style={{
        position: "fixed",
        left: Math.min(rect.left, window.innerWidth - 280),
        top: rect.top - 8,
        transform: "translateY(-100%)",
        zIndex: 10000,
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <PersonHoverCard id={personId} />
    </div>,
    document.body,
  );
}

/** Stamps cached display names onto rendered mention chips (see the name-cache effect). */
function patchChipLabels(container: HTMLElement | null, names: Map<string, string>) {
  if (!container) return;
  container
    .querySelectorAll<HTMLElement>("[data-mention-id]")
    .forEach((el) => {
      const id = el.getAttribute("data-mention-id");
      if (!id) return;
      const name = names.get(id);
      if (name) el.setAttribute("data-mention-label", name);
    });
}

// ── Main component ────────────────────────────────────────────────────────────

export function MilkdownEditor({
  content,
  onChange,
  onImageUpload,
  onMentionClick,
  className = "",
  readOnly = false,
  enableMentions = false,
  ref,
}: MilkdownEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const crepeRef = useRef<Crepe | null>(null);
  /** People mentioned in the text the editor was given, and those picked or pasted since. */
  const loadedMentionsRef = useRef<Set<string>>(new Set());
  const isPersonRef = useRef<IsPerson>((id) => nameCacheRef.current.has(id) || loadedMentionsRef.current.has(id));
  /** Set until separateComposedText has checked the text composed there. */
  const composedAfterRef: ComposedAfterRef = useRef(null);
  useImperativeHandle(ref, () => ({
    getMarkdown: () => {
      // A save can come right after a composition ends (tapping Save ends it)
      crepeRef.current?.editor.action((ctx) => separateComposedText(ctx.get(editorViewCtx), composedAfterRef));
      return crepeRef.current?.getMarkdown() ?? null;
    },
    flush: () => { crepeRef.current?.on((listener) => listener.flush()); },
    replaceText: (markdown) => {
      if (!crepeRef.current) return false;
      loadedMentionsRef.current = mentionIdsIn(markdown);
      composedAfterRef.current = null;
      crepeRef.current.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const cursor = view.state.selection.from;
        const focused = view.hasFocus();
        // A new document state: no undo history, and changes are reported against the new text.
        // It also rebuilds the plugins' elements, which drops the focus and the cursor
        replaceAll(markdown, true)(ctx);
        const { doc, tr } = view.state;
        view.dispatch(tr.setSelection(Selection.near(doc.resolve(Math.min(cursor, doc.content.size)))));
        if (focused) view.focus();
      });
      return true;
    },
  }), []);
  // Latest props for editor callbacks that outlive the render they came from
  const onChangeRef = useRef(onChange);
  const onImageUploadRef = useRef(onImageUpload);
  const initialContentRef = useRef(content);
  useEffect(() => {
    onChangeRef.current = onChange;
    onImageUploadRef.current = onImageUpload;
  }, [onChange, onImageUpload]);
  const crepeReadyRef = useRef(false);
  // Track readOnly in a ref so content-apply helpers can access it without stale closures
  const readOnlyRef = useRef(readOnly);
  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);

  // Mention hover card state
  const [mentionHover, setMentionHover] = useState<{
    personId: string;
    rect: DOMRect;
  } | null>(null);
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // @mention UI state
  const [mentionUI, setMentionUI] = useState<MentionUIState>({
    active: false,
    query: "",
    from: 0,
    to: 0,
    rect: null,
  });
  // State setters are stable, so this never needs updating
  const setMentionUIRef = useRef(setMentionUI);
  const mentionListRef = useRef<MentionListHandle | null>(null);
  const mentionSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mentionItems, setMentionItems] = useState<SlimPersonSummary[]>([]);

  // Name cache for mention decorations.
  // nameCacheRef is read by the ProseMirror decoration plugin (stable ref, no re-render).
  // nameCacheVersion increments when new names arrive, triggering a DOM-patch effect.
  // The private placeholder (§6.14) is never fetched: it is always "Private Individual"
  const nameCacheRef = useRef<Map<string, string>>(new Map([[PRIVATE_PERSON_ID, PRIVATE_PERSON_NAME]]));
  const [nameCacheVersion, setNameCacheVersion] = useState(0);

  // Ref used by the ProseMirror mention plugin to forward Arrow/Enter/Escape
  // key events to the MentionList before ProseMirror handles them.
  const mentionKeyDownRef = useRef<(key: string) => boolean>(() => false);

  // ── Initialize Crepe on mount ─────────────────────────────────────────────

  useEffect(() => {
    if (!containerRef.current) return;

    loadedMentionsRef.current = mentionIdsIn(initialContentRef.current);
    const crepe = new Crepe({
      root: containerRef.current,
      defaultValue: initialContentRef.current,
      features: {
        [CrepeFeature.CodeMirror]: false,
        [CrepeFeature.Latex]: false,
      },
      featureConfigs: {
        [CrepeFeature.BlockEdit]: {
          advancedGroup: {
            codeBlock: null,
            math: null,
          },
        },
        [CrepeFeature.ImageBlock]: {
          // Content is written by other users: never load a script-capable URL.
          proxyDomURL: safeImageSrc,
          onUpload: async (file: File) => {
            const handler = onImageUploadRef.current;
            if (!handler) return URL.createObjectURL(file);
            const filename = await handler(file);
            return `/assets/${filename}`;
          },
        },
      },
    });

    // Add ProseMirror plugins — imageDropPlugin goes FIRST so its handleDrop
    // and handlePaste win priority over all other handlers (including Milkdown's
    // default base64-uploader). Decoration/mention plugins go after built-ins.
    const imageDropPlugin = makeImageDropPlugin(onImageUploadRef);
    const afterPlugins: Plugin[] = [
      makeMentionBackspacePlugin(),
      makeMentionSpacePlugin(isPersonRef.current, (ids) => ids.forEach((id) => loadedMentionsRef.current.add(id)), composedAfterRef),
      makeMentionDecorPlugin(nameCacheRef),
    ];
    if (enableMentions) afterPlugins.push(makeMentionPlugin(setMentionUIRef, mentionKeyDownRef, isPersonRef.current));

    crepe.editor.config((ctx) => {
      ctx.update(prosePluginsCtx, (prev) => [imageDropPlugin, ...prev, ...afterPlugins]);
    });

    // Register onChange listener
    crepe.on((listener) => {
      listener.markdownUpdated((_, markdown, previous) => {
        // Milkdown tidying its own document (list labels), with the same text as a result:
        // nothing was typed
        if (markdown === previous) return;
        onChangeRef.current(markdown);
      });
    });

    // create() is async. If this effect is cleaned up before it resolves (StrictMode's
    // double mount, or a tab switch), destroying then is a no-op: the late create() would
    // still attach a second, orphaned editor to the container and take crepeRef, so typing
    // went to one editor and getMarkdown() read the other. Destroy once create() settles.
    let disposed = false;
    let created = false;
    crepe.create().then(() => {
      if (disposed) {
        crepe.destroy();
        return;
      }
      created = true;
      crepeRef.current = crepe;
      crepeReadyRef.current = true;
      crepe.setReadonly(readOnlyRef.current);

      // If names were cached before Crepe was ready (fast-fetch path), patch chips now
      if (nameCacheRef.current.size > 0) {
        patchChipLabels(containerRef.current, nameCacheRef.current);
      }
    });

    return () => {
      disposed = true;
      crepeReadyRef.current = false;
      if (crepeRef.current === crepe) crepeRef.current = null;
      if (created) crepe.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Only on mount

  // ── Toggle readOnly ───────────────────────────────────────────────────────

  useEffect(() => {
    if (!crepeReadyRef.current || !crepeRef.current) return;
    crepeRef.current.setReadonly(readOnly);
  }, [readOnly]);

  // ── Fetch mention suggestions ─────────────────────────────────────────────

  useEffect(() => {
    const trimmedQuery = mentionUI.query.trim();
    if (!mentionUI.active || trimmedQuery.length < 1) {
      setMentionItems([]);
      return;
    }
    let cancelled = false;
    if (mentionSearchTimerRef.current) clearTimeout(mentionSearchTimerRef.current);
    mentionSearchTimerRef.current = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(trimmedQuery)}&limit=8`)
        .then((r) => (r.ok ? r.json() : { people: [] }))
        .then((data) => {
          if (!cancelled) setMentionItems(data.people ?? []);
        })
        .catch(() => {});
    }, 150);
    return () => {
      cancelled = true;
      if (mentionSearchTimerRef.current) clearTimeout(mentionSearchTimerRef.current);
    };
  }, [mentionUI.active, mentionUI.query]);

  // ── Pre-fetch names for existing @mentions in content ─────────────────────

  useEffect(() => {
    if (!enableMentions || !content) return;
    // Sanitize escaped underscores/spaces before extracting IDs (Milkdown serializes
    // underscores as \_ and spaces as &#x20; in the raw markdown it stores)
    const sanitized = content.replace(/&#x20;/g, ' ').replace(/\\_/g, '_');
    const ids = Array.from(sanitized.matchAll(/@(N_[a-zA-Z0-9_-]+)/g)).map(
      (m) => m[1],
    );
    const toFetch = ids.filter((id) => !nameCacheRef.current.has(id));
    if (toFetch.length === 0) return;

    let cancelled = false;
    Promise.all(
      toFetch.map((id) =>
        fetch(`/api/people/${encodeURIComponent(id)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((p) => (p ? { id, name: getDisplayName(p) } : null))
          .catch(() => null),
      ),
    ).then((results) => {
      if (cancelled) return;
      let changed = false;
      for (const r of results) {
        if (r?.name) {
          nameCacheRef.current.set(r.id, r.name);
          changed = true;
        }
      }
      if (changed) {
        setNameCacheVersion((v) => v + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enableMentions, content]);

  // ── Patch mention chip labels directly in the DOM ─────────────────────────
  // ProseMirror skips re-calling decorations() when only metadata changes on a
  // transaction (doc unchanged), so forceDecorUpdate() alone is unreliable for
  // applying names to already-rendered chips. Directly setting data-mention-label
  // on the DOM nodes bypasses that optimisation entirely.
  // Two paths cover both race outcomes:
  //   A) Fetches resolve AFTER Crepe is ready → nameCacheVersion effect patches chips
  //   B) Fetches resolve BEFORE Crepe is ready → patchChipLabels() called from
  //      crepe.create().then() once chips are in the DOM

  useEffect(() => {
    if (nameCacheVersion === 0) return;
    patchChipLabels(containerRef.current, nameCacheRef.current);
  }, [nameCacheVersion]);

  // ── Where the mention being typed is now ─────────────────────────────────

  const mentionFrom = mentionUI.from;
  const mentionRect = mentionUI.rect;
  const getMentionAnchor = useCallback((): MentionAnchor | null => {
    let anchor: MentionAnchor | null = mentionRect;
    crepeRef.current?.editor.action((ctx) => {
      try {
        const { left, top, bottom } = ctx.get(editorViewCtx).coordsAtPos(mentionFrom);
        anchor = { left, top, bottom };
      } catch { /* the text changed under it: the plugin's next update moves or closes it */ }
    });
    return anchor;
  }, [mentionFrom, mentionRect]);

  // ── Insert mention ────────────────────────────────────────────────────────

  const insertMention = useCallback(
    (person: SlimPersonSummary) => {
      const { from, to } = mentionUI;
      const name = getDisplayName(person);
      loadedMentionsRef.current.add(person.id);
      if (name) {
        nameCacheRef.current.set(person.id, name);
        setNameCacheVersion((v) => v + 1);
      }

      if (crepeRef.current) {
        crepeRef.current.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const { tr, schema } = view.state;
          const next = view.state.doc.textBetween(to, Math.min(to + 1, view.state.doc.resolve(to).end()));
          view.dispatch(
            tr.replaceWith(from, to, schema.text(`@${person.id}${JOINS_MENTION.test(next) ? " " : ""}`)),
          );
          view.focus();
        });
      }
      setMentionUI({ active: false, query: "", from: 0, to: 0, rect: null });
    },
    [mentionUI],
  );

  // ── Keyboard: mention navigation ─────────────────────────────────────────
  // mentionKeyDownRef is called by the ProseMirror plugin (before ProseMirror
  // handles the key), so Arrow/Enter keys reach the MentionList first.

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // Fallback path for keys that bubble to the wrapper div
      if (!mentionUI.active) return;
      if (["ArrowUp", "ArrowDown", "Enter", "Escape"].includes(e.key)) {
        e.preventDefault();
      }
    },
    [mentionUI.active],
  );

  // Keep mentionKeyDownRef pointing at the current handler so the plugin
  // can call it without stale closure issues.
  useEffect(() => {
    mentionKeyDownRef.current = (key: string) => {
      if (key === "Escape") {
        setMentionUI({ active: false, query: "", from: 0, to: 0, rect: null });
        return true;
      }
      if (["ArrowUp", "ArrowDown", "Enter"].includes(key)) {
        const syntheticEvent = new KeyboardEvent("keydown", { key, bubbles: true });
        return mentionListRef.current?.onKeyDown(syntheticEvent) ?? false;
      }
      return false;
    };
  }, []);

  // ── Hover: show person preview card on mention chips ─────────────────────

  const handlePointerOver = useCallback((e: React.PointerEvent) => {
    // A tap goes straight to the person
    if (e.pointerType === "touch") return;
    const chip = (e.target as HTMLElement).closest(
      "[data-mention-id]",
    ) as HTMLElement | null;
    if (!chip) return;
    const id = chip.getAttribute("data-mention-id");
    if (!id || isPrivatePlaceholder(id)) return;
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    setMentionHover({ personId: id, rect: chip.getBoundingClientRect() });
  }, []);

  const handlePointerOut = useCallback((e: React.PointerEvent) => {
    const related = e.relatedTarget as HTMLElement | null;
    if (
      related?.closest("[data-mention-id]") ||
      related?.closest(".mention-hover-card")
    )
      return;
    if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
    hoverTimeoutRef.current = setTimeout(() => setMentionHover(null), 120);
  }, []);

  // ── Click: handle mention chips + external links ─────────────────────────

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;

      // Mention chip navigation (read-only mode)
      if (onMentionClick && readOnly) {
        const chip = target.closest("[data-mention-id]") as HTMLElement | null;
        if (chip) {
          const id = chip.getAttribute("data-mention-id");
          if (id) {
            e.preventDefault();
            // A private person shown to a guest has no page to open
            if (!isPrivatePlaceholder(id)) onMentionClick(id);
            return;
          }
        }
      }

      // External link handling: normalize protocol-less hostnames and open in new tab.
      // Leave absolute paths (/...), relative paths (./...), and hash links to the SPA/router.
      const anchor = target.closest("a") as HTMLAnchorElement | null;
      if (anchor) {
        const rawHref = anchor.getAttribute("href") ?? "";
        if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("/") || rawHref.startsWith("./") || rawHref.startsWith("../")) {
          return;
        }
        e.preventDefault();
        const hasProtocol = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(rawHref);
        const href = hasProtocol ? rawHref : `https://${rawHref}`;
        window.open(href, "_blank", "noopener,noreferrer");
      }
    },
    [onMentionClick, readOnly],
  );


  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div
      className={`milkdown-crepe-wrapper${readOnly ? " read-only" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={handleKeyDown}
      onDragOver={(e) => { if (!readOnly) e.preventDefault(); }}
      onClick={handleClick}
      onPointerOver={handlePointerOver}
      onPointerOut={handlePointerOut}
    >
      <div ref={containerRef} />
      {enableMentions &&
        mentionUI.active &&
        !!mentionUI.rect &&
        mentionItems.length > 0 &&
        createPortal(
          <MentionPopup anchor={getMentionAnchor} within={containerRef}>
            <MentionList
              ref={mentionListRef}
              items={mentionItems}
              command={insertMention}
            />
          </MentionPopup>,
          document.body,
        )}
      {mentionHover && (
        <MentionHoverCard
          personId={mentionHover.personId}
          rect={mentionHover.rect}
          onMouseEnter={() => {
            if (hoverTimeoutRef.current) clearTimeout(hoverTimeoutRef.current);
          }}
          onMouseLeave={() => setMentionHover(null)}
        />
      )}
    </div>
  );
}
