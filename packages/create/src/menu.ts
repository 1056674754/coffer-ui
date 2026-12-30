import type {
  CreateHost,
  CreateMenuItem,
  CreateMenuSection,
  CreateNodeKind,
} from "@coffer-ui/core";

/** Default titles the server assigns on create (Feishu uses the same "未命名…" pattern). */
export const CREATE_DEFAULT_TITLES: Record<CreateNodeKind, string> = {
  doc: "未命名文档",
  folder: "未命名文件夹",
  slides: "未命名幻灯片",
  sheet: "未命名表格",
  table: "未命名多维表格",
  app: "未命名应用",
};

/**
 * Feishu-style 「+ 新建 ▾」 menu, data-driven.
 *
 * Sections mirror eduhub `buildKbNewMenuItems` (kbMenus.tsx):
 *   create: 文档 / 文件夹 / 多维表格 / 电子表格 / 幻灯片
 *   import: 上传文件 / 添加链接
 *   soon:   应用 / 知识库 / 表单 (disabled placeholders shown as 即将上线)
 */
export function buildCreateMenuSections(
  host: CreateHost,
  parentId?: string | null,
): CreateMenuSection[] {
  const create = (kind: CreateNodeKind, label: string, icon: string, id: string): CreateMenuItem => ({
    id,
    label,
    icon,
    group: "create",
    status: "ready",
    onSelect: async () => {
      await host.createNode(kind, { parentId: parentId ?? null });
    },
  });

  return [
    {
      id: "create",
      items: [
        create("doc", "文档", "doc", "new-doc"),
        create("folder", "文件夹", "folder", "new-folder"),
        create("table", "多维表格", "bitable", "new-bitable"),
        create("sheet", "电子表格", "sheet", "new-sheet"),
        create("slides", "幻灯片", "slides", "new-slides"),
      ],
    },
    {
      id: "import",
      items: [
        host.uploadFile
          ? { id: "upload", label: "上传文件", icon: "upload", group: "import", status: "ready" }
          : { id: "upload", label: "上传文件", icon: "upload", group: "import", status: "soon", soonHint: "宿主未提供上传能力" },
        host.addLink
          ? { id: "link", label: "添加链接", icon: "link", group: "import", status: "ready" }
          : { id: "link", label: "添加链接", icon: "link", group: "import", status: "soon", soonHint: "宿主未提供链接能力" },
      ],
    },
    {
      id: "soon",
      items: [
        { id: "app", label: "应用", icon: "app", group: "soon", status: "soon", soonHint: "即将上线" },
        { id: "wiki", label: "知识库", icon: "wiki", group: "soon", status: "soon", soonHint: "即将上线" },
        { id: "form", label: "表单", icon: "form", group: "soon", status: "soon", soonHint: "即将上线" },
      ],
    },
  ];
}

/** Flat view, helpful for tests and keyboard navigation. */
export function flattenCreateMenu(sections: readonly CreateMenuSection[]): CreateMenuItem[] {
  return sections.flatMap((section) => section.items);
}

/** Labels of the default Feishu-parity menu, in display order. */
export function defaultCreateLabels(): string[] {
  return ["文档", "文件夹", "多维表格", "电子表格", "幻灯片", "上传文件", "添加链接", "应用", "知识库", "表单"];
}
