# coffer-file-server

Minimal open-source file service for studio apps (MIT). Files are stored on disk
under `FILE_SERVER_DIR`, metadata in SQLite (`FILE_SERVER_DB`).

```bash
FILE_SERVER_ADDR=127.0.0.1:8790 FILE_SERVER_DIR=./files FILE_SERVER_DB=./files.db cargo run --release
# optional shared token: FILE_SERVER_TOKEN=secret ...
```

## API

| method | path | description |
| --- | --- | --- |
| `GET` | `/health` | liveness probe |
| `POST` | `/api/files?name=foo.png` | upload raw bytes body (max 256MB); returns `{file}` |
| `GET` | `/api/files` | list files (newest first) |
| `GET` | `/api/files/{id}` | download file bytes (keeps content-type + filename) |
| `DELETE` | `/api/files/{id}` | delete metadata + blob |

When `FILE_SERVER_TOKEN` is set, send `Authorization: Bearer <token>` or `?token=<token>`.
