import type { CollabRole, SlidesCollabConfig } from "@coffer-ui/core";

/** Subset of pptx-react-viewer's CollaborationConfig that @coffer-ui/slides fills in. */
export interface SlidesViewerCollaboration {
  roomId: string;
  serverUrl: string;
  transport: "websocket";
  userName: string;
  userColor?: string;
  authToken?: string;
  role: "owner" | "collaborator" | "viewer";
  writeBackDebounceMs?: number;
  onWriteBack?: (bytes: Uint8Array) => void;
}

export interface BuildSlidesCollaborationOptions {
  readonly userName: string;
  readonly userColor?: string;
  readonly writeBackDebounceMs?: number;
  /** Persists the owner's serialized pptx bytes (SlidesHost.saveBytes). */
  readonly onWriteBack: (bytes: Uint8Array) => void | Promise<void>;
  /** Override the role; defaults to the role on the collab config. */
  readonly role?: CollabRole;
}

export function mapCollabRole(role: CollabRole | undefined): "owner" | "collaborator" | "viewer" {
  if (role === "owner") return "owner";
  if (role === "viewer") return "viewer";
  return "collaborator";
}

/**
 * Translate the core `SlidesCollabConfig` (wsUrl + roomId + token + role)
 * into the `collaboration` prop expected by pptx-react-viewer.
 *
 * The viewer builds its own y-websocket URL as `${serverUrl}/${roomId}`; we
 * therefore pass the wsUrl with any query string removed and forward the token
 * through `authToken` (sent as `?auth=`/auth message by y-websocket) instead.
 */
export function buildSlidesCollaboration(
  config: SlidesCollabConfig,
  options: BuildSlidesCollaborationOptions,
): SlidesViewerCollaboration {
  const serverUrl = config.wsUrl.split("?")[0].replace(/\/+$/, "");
  return {
    roomId: config.roomId,
    serverUrl,
    transport: "websocket",
    userName: options.userName,
    userColor: options.userColor,
    authToken: config.token,
    role: mapCollabRole(options.role ?? config.role),
    writeBackDebounceMs: options.writeBackDebounceMs ?? 5000,
    onWriteBack: (bytes: Uint8Array) => {
      void options.onWriteBack(bytes);
    },
  };
}
