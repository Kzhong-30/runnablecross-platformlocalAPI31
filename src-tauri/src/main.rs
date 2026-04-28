
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rusqlite::{Connection, Result as SqlResult};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Serialize, Deserialize)]
pub struct RequestHistory {
    pub id: i32,
    pub method: String,
    pub url: String,
    pub headers: String,
    pub body: String,
    pub response: String,
    pub timestamp: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Environment {
    pub id: i32,
    pub name: String,
    pub variables: String,
}

fn get_data_dir() -> PathBuf {
    let mut path = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    path.push("api-tester");
    path
}

fn init_db() -> SqlResult<Connection> {
    let app_dir = get_data_dir();
    if !PathBuf::exists(&app_dir) {
        fs::create_dir_all(&app_dir).expect("Failed to create app directory");
    }
    let db_path = app_dir.join("api-tester.db");
    let conn = Connection::open(db_path)?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS request_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            method TEXT NOT NULL,
            url TEXT NOT NULL,
            headers TEXT,
            body TEXT,
            response TEXT,
            timestamp TEXT NOT NULL
        )",
        [],
    )?;

    conn.execute(
        "CREATE TABLE IF NOT EXISTS environments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            variables TEXT NOT NULL
        )",
        [],
    )?;

    Ok(conn)
}

#[tauri::command]
async fn save_request_history(
    method: String,
    url: String,
    headers: String,
    body: String,
    response: String,
) -> Result<(), String> {
    let conn = init_db().map_err(|e| e.to_string())?;
    let timestamp = chrono::Local::now().to_rfc3339();

    conn.execute(
        "INSERT INTO request_history (method, url, headers, body, response, timestamp) VALUES (?, ?, ?, ?, ?, ?)",
        rusqlite::params![method, url, headers, body, response, timestamp],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
async fn get_request_history() -> Result<Vec<RequestHistory>, String> {
    let conn = init_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, method, url, headers, body, response, timestamp FROM request_history ORDER BY timestamp DESC LIMIT 100",
        )
        .map_err(|e| e.to_string())?;

    let history_iter = stmt
        .query_map([], |row| {
            Ok(RequestHistory {
                id: row.get(0)?,
                method: row.get(1)?,
                url: row.get(2)?,
                headers: row.get(3)?,
                body: row.get(4)?,
                response: row.get(5)?,
                timestamp: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut history = Vec::new();
    for item in history_iter {
        history.push(item.map_err(|e| e.to_string())?);
    }

    Ok(history)
}

#[tauri::command]
async fn save_environment(name: String, variables: String) -> Result<(), String> {
    let conn = init_db().map_err(|e| e.to_string())?;

    conn.execute(
        "INSERT OR REPLACE INTO environments (name, variables) VALUES (?, ?)",
        rusqlite::params![name, variables],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
async fn delete_environment(id: i32) -> Result<(), String> {
    let conn = init_db().map_err(|e| e.to_string())?;

    conn.execute("DELETE FROM environments WHERE id = ?", rusqlite::params![id])
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
async fn get_environments() -> Result<Vec<Environment>, String> {
    let conn = init_db().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, name, variables FROM environments ORDER BY name")
        .map_err(|e| e.to_string())?;

    let env_iter = stmt
        .query_map([], |row| {
            Ok(Environment {
                id: row.get(0)?,
                name: row.get(1)?,
                variables: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut envs = Vec::new();
    for item in env_iter {
        envs.push(item.map_err(|e| e.to_string())?);
    }

    Ok(envs)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            save_request_history,
            get_request_history,
            save_environment,
            delete_environment,
            get_environments
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}