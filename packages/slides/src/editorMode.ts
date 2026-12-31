import type { ToolbarActionId } from "pptx-react-viewer";

export type SlidesEditorMode = "simple" | "pro";

export const EDITOR_MODE_STORAGE_KEY = "kb_slides_editor_mode";

export function readStoredEditorMode(): SlidesEditorMode {
  try {
    return localStorage.getItem(EDITOR_MODE_STORAGE_KEY) === "pro" ? "pro" : "simple";
  } catch {
    return "simple";
  }
}

export function storeEditorMode(mode: SlidesEditorMode): void {
  try {
    localStorage.setItem(EDITOR_MODE_STORAGE_KEY, mode);
  } catch {
    /* storage unavailable */
  }
}

/** 精简模式隐藏内核专业 Ribbon 标签（沿用 Eduhub 清单）。 */
export const SIMPLE_MODE_HIDDEN_ACTIONS: ToolbarActionId[] = [
  "file",
  "home",
  "insert",
  "draw",
  "design",
  "transitions",
  "animations",
  "slideShow",
  "record",
  "review",
  "view",
  "help",
  "share",
  "broadcast",
  "export",
  "notes",
];
