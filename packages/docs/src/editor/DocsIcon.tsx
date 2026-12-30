import React from "react";

export type DocsIconName = "add" | "archive" | "bell" | "bold" | "check" | "checklist" | "chevron" | "close" | "code" | "copy" | "document" | "download" | "edit" | "expand" | "external" | "eye" | "globe" | "italic" | "list" | "list-ordered" | "menu" | "moon" | "more" | "redo" | "search" | "share" | "sun" | "trash" | "underline" | "undo";

const paths: Record<DocsIconName, readonly string[]> = {
  add: ["M12 5v14", "M5 12h14"],
  bell: ["M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9", "M10 21h4"],
  bold: ["M8 5h5a4 4 0 0 1 0 8H8z", "M8 13h6a4 4 0 0 1 0 8H8z"],
  check: ["m5 12 4 4L19 6"],
  checklist: ["M4 6h4v4H4z", "m5 7 1 1 2-2", "M11 8h9", "M4 15h4v4H4z", "M11 17h9"],
  chevron: ["m9 18 6-6-6-6"],
  close: ["M6 6l12 12", "M18 6 6 18"],
  copy: ["M9 9h11v11H9z", "M15 9V4H4v11h5"],
  code: ["m9 8-4 4 4 4", "m15 8 4 4-4 4"],
  document: ["M6 3h8l4 4v14H6z", "M14 3v5h5", "M9 13h6", "M9 17h6"],
  download: ["M12 3v12", "m7 10 5 5 5-5", "M5 21h14"],
  edit: ["m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10z", "m14 7 3 3"],
  expand: ["M4 9V4h5", "M20 9V4h-5", "M4 15v5h5", "M20 15v5h-5"],
  eye: ["M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z", "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"],
  archive: ["M4 8h16v12H4z", "M4 8l2-4h12l2 4", "M12 11v6", "M10 11h4"],
  external: ["M14 4h6v6", "M20 4 10 14", "M19 13v7H4V5h7"],
  globe: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z", "M3 12h18", "M12 3c2.5 2.6 3.6 5.6 3.6 9s-1.1 6.4-3.6 9c-2.5-2.6-3.6-5.6-3.6-9s1.1-6.4 3.6-9Z"],
  italic: ["M10 5h7", "M7 19h7", "m14 5-4 14"],
  list: ["M9 6h11", "M9 12h11", "M9 18h11", "M4 6h.01", "M4 12h.01", "M4 18h.01"],
  "list-ordered": ["M10 6h10", "M10 12h10", "M10 18h10", "M4 5h2v3", "M4 11h2l-2 3h2", "M4 17h2v3H4"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  moon: ["M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"],
  more: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  redo: ["m16 7 4 4-4 4", "M20 11h-8a6 6 0 0 0-6 6"],
  search: ["m20 20-4.5-4.5", "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z"],
  share: ["M12 16V3", "m7 8 5-5 5 5", "M5 13v7h14v-7"],
  sun: ["M12 2v2", "M12 20v2", "m4.93 4.93 1.42 1.42", "m17.66 17.66 1.41 1.41", "M2 12h2", "M20 12h2", "m6.35 17.66-1.42 1.41", "m19.07 4.93-1.41 1.42", "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M7 7l1 14h8l1-14", "M10 11v6", "M14 11v6"],
  underline: ["M7 4v7a5 5 0 0 0 10 0V4", "M5 20h14"],
  undo: ["m8 7-4 4 4 4", "M4 11h8a6 6 0 0 1 6 6"],
};

export function DocsIcon({ name, size = "medium" }: { name: DocsIconName; size?: "large" | "medium" | "small" }) {
  return (
    <svg aria-hidden="true" className={`docs-icon docs-icon--${size}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      {paths[name].map((path) => <path d={path} key={path} />)}
    </svg>
  );
}
