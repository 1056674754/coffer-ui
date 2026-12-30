//! coffer-bitable — Rust backend for the Coffer multi-dimensional table.
//!
//! Usage in Coffer (or any axum 0.8 app):
//! ```no_run
//! use std::sync::Arc;
//! use coffer_bitable::{BitableState, router};
//!
//! let state = Arc::new(BitableState::open("coffer.db").expect("open bitable db"));
//! let app: axum::Router = axum::Router::new().merge(router(state));
//! ```
//!
//! REST routes live under `/api/bitable/*`, live events on `/ws/bitable/{table_id}`.
//! Auth is delegated to the host (REST) or an optional shared token (`?token=`, WS).

pub mod api;
pub mod db;
pub mod model;
pub mod ws;

use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::Router;

pub use db::Store;
pub use model::{
    ApiError, Comment, Condition, Conjunction, Field, Filter, QueryResult, QuerySpec, Record,
    Revision, SortSpec, Table, View, FIELD_TYPES,
};
pub use ws::LiveHub;

pub struct BitableState {
    pub store: Mutex<Store>,
    pub hub: LiveHub,
    pub token: Option<String>,
}

impl BitableState {
    pub fn new(store: Store) -> Self {
        Self { store: Mutex::new(store), hub: LiveHub::new(), token: None }
    }

    pub fn open(path: impl AsRef<Path>) -> Result<Self, ApiError> {
        Ok(Self::new(Store::open(path)?))
    }

    pub fn open_in_memory() -> Result<Self, ApiError> {
        Ok(Self::new(Store::open_in_memory()?))
    }

    /// Require `?token=<value>` on the live WebSocket endpoint.
    pub fn with_token(mut self, token: impl Into<String>) -> Self {
        self.token = Some(token.into());
        self
    }
}

pub fn router(state: Arc<BitableState>) -> Router {
    api::router(state)
}
