//! # coffer-collab
//!
//! Real-time collaboration servers for Coffer UI:
//!
//! - [`sheet`]: JSON changeset rooms at `/ws/sheet/{docId}` (pairs with `@coffer-ui/sheet`)
//! - [`yjs`]: y-websocket compatible Yjs rooms at `/ws/yjs/{roomId}` (pairs with `@coffer-ui/slides`)
//! - [`docs`]: Hocuspocus-compatible server wrapping `hocuspocu-rs` (pairs with `@coffer-ui/docs`)
//!
//! ```
//! use coffer_collab::{sheet, yjs};
//! let app = axum::Router::new()
//!     .merge(sheet::router(sheet::SheetCollabState::open_in_memory().unwrap()))
//!     .merge(yjs::router(yjs::YjsCollabState::open_in_memory().unwrap()));
//! let _ = app;
//! ```

pub mod docs;
pub mod sheet;
pub mod yjs;
