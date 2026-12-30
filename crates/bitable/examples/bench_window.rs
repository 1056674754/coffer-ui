//! 1000 万行窗口基准：验证 `bitable_records` 的 keyset 游标分页在千万行规模下的延迟。
//!
//! Usage: cargo run --release --example bench_window -- [rows] [db_path]
//! Default: rows = 10_000_000, db_path = /tmp/coffer-bitable-bench.db

use std::time::Instant;

use coffer_bitable::{QuerySpec, Store};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let n: i64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(10_000_000);
    let path = args.next().unwrap_or_else(|| "/tmp/coffer-bitable-bench.db".to_string());
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(format!("{path}-wal"));
    let _ = std::fs::remove_file(format!("{path}-shm"));

    let store = Store::open(&path)?;
    let table = store.create_table("资产台账（1000万）")?;
    let f_name = store.create_field(&table.id, "名称", "text", serde_json::json!({}))?.id;
    let f_status = store.create_field(&table.id, "状态", "single_select", serde_json::json!({}))?.id;
    let f_progress = store.create_field(&table.id, "进度", "progress", serde_json::json!({}))?.id;

    let t0 = Instant::now();
    let conn = store.conn();
    conn.execute_batch("PRAGMA synchronous=OFF;")?;
    conn.execute_batch("BEGIN IMMEDIATE;")?;
    {
        let mut stmt = conn.prepare(
            "INSERT INTO bitable_records(table_id, values_json, version, created_by, updated_by, created_at, updated_at) \
             VALUES (?1, ?2, 1, 'bench', 'bench', ?3, ?3)",
        )?;
        for i in 0..n {
            let values = serde_json::json!({
                f_name.as_str(): format!("资产条目 #{i}"),
                f_status.as_str(): if i % 3 == 0 { "待开始" } else if i % 3 == 1 { "进行中" } else { "已完成" },
                f_progress.as_str(): i % 101,
            });
            stmt.execute(rusqlite::params![table.id, values.to_string(), i])?;
        }
    }
    conn.execute_batch("COMMIT;")?;
    conn.execute_batch("PRAGMA synchronous=NORMAL; PRAGMA wal_checkpoint(TRUNCATE);")?;
    let insert_s = t0.elapsed().as_secs_f64();
    let size_mb = std::fs::metadata(&path).map(|m| m.len() as f64 / 1024.0 / 1024.0).unwrap_or(0.0);
    println!("inserted {n} rows in {insert_s:.1}s ({:.0} rows/s), db {size_mb:.0} MB", n as f64 / insert_s);

    let last_id: i64 = conn.query_row("SELECT MAX(id) FROM bitable_records", [], |r| r.get(0))?;
    assert_eq!(last_id, n);

    // 第一页（keyset 起点）
    let t = Instant::now();
    let first = store.query_records(&table.id, &QuerySpec { limit: Some(50), projection: vec![f_name.clone()], ..Default::default() })?;
    println!("first page: {} rows, next_cursor={:?}, {:.2} ms", first.records.len(), first.next_cursor, t.elapsed().as_secs_f64() * 1000.0);

    // 深页：keyset after_id（游标窗口）
    let cursor = last_id - 50;
    let mut best = f64::MAX;
    let mut sum = 0.0;
    for _ in 0..20 {
        let t = Instant::now();
        let r = store.query_records(&table.id, &QuerySpec { limit: Some(50), after_id: Some(cursor), projection: vec![f_name.clone()], ..Default::default() })?;
        let ms = t.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(r.records.len(), 50);
        assert!(r.records.iter().all(|rec| rec.id > cursor));
        best = best.min(ms);
        sum += ms;
    }
    println!("deep keyset page (after_id={cursor}, limit=50): avg {:.2} ms, min {:.2} ms over 20 runs", sum / 20.0, best);

    // 对照：OFFSET 深页（无 keyset 时的退化路径）
    let t = Instant::now();
    let r = store.query_records(&table.id, &QuerySpec { limit: Some(50), offset: Some(cursor), projection: vec![f_name.clone()], ..Default::default() })?;
    println!("deep OFFSET page (offset={cursor}, limit=50): {} rows, {:.1} ms", r.records.len(), t.elapsed().as_secs_f64() * 1000.0);

    // 总行数（可选 includeTotal）
    let t = Instant::now();
    let cnt = store.count_records(&table.id)?;
    println!("count_records: {cnt}, {:.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    Ok(())
}
