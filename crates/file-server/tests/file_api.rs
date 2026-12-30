use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use coffer_file_server::{router, FileState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

#[tokio::test]
async fn upload_download_list_delete_roundtrip() {
    let tmp = std::env::temp_dir().join(format!("coffer-fs-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let state = Arc::new(FileState::open(tmp.join("blobs"), tmp.join("meta.db")).unwrap().with_token("s3cret"));
    let app = router(state);

    // unauthorized without token
    let res = app.clone().oneshot(Request::post("/api/files?name=a.txt").body(Body::from("hi")).unwrap()).await.unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);

    let res = app
        .clone()
        .oneshot(
            Request::post("/api/files?name=%E8%AE%BE%E5%AE%9A.txt")
                .header("authorization", "Bearer s3cret")
                .header("content-type", "text/plain")
                .body(Body::from("hello coffer"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let created: Value = serde_json::from_slice(&body).unwrap();
    let id = created["file"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["file"]["size"], 12);

    let res = app.clone().oneshot(Request::get("/api/files").header("authorization", "Bearer s3cret").body(Body::empty()).unwrap()).await.unwrap();
    let list: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(list["files"].as_array().unwrap().len(), 1);

    let res = app
        .clone()
        .oneshot(Request::get(format!("/api/files/{id}?token=s3cret")).body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&bytes[..], b"hello coffer");

    let res = app
        .clone()
        .oneshot(Request::delete(format!("/api/files/{id}")).header("authorization", "Bearer s3cret").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let res = app
        .clone()
        .oneshot(Request::get(format!("/api/files/{id}")).header("authorization", "Bearer s3cret").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    let _ = std::fs::remove_dir_all(&tmp);
}
