#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::ipc::{InvokeBody, Request};

fn save_bytes(request: Request<'_>, extension: &str, description: &str, default_name: &str) -> Result<Option<String>, String> {
  let bytes = match request.body() {
    InvokeBody::Raw(bytes) => bytes,
    _ => return Err("バイナリデータの受け取りに失敗しました。".into()),
  };
  let file_name = request.headers().get("x-filename")
    .and_then(|v| v.to_str().ok())
    .filter(|s| !s.is_empty() && !s.contains(['/', '\\', ':']))
    .unwrap_or(default_name);
  let Some(mut path) = rfd::FileDialog::new()
    .add_filter(description, &[extension])
    .set_file_name(file_name)
    .save_file() else {
    return Ok(None);
  };
  if path.extension().is_none() {
    path.set_extension(extension);
  }
  std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
  Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
fn save_audio(request: Request<'_>) -> Result<Option<String>, String> {
  save_bytes(request, "wav", "WAV 音声", "digest.wav")
}

#[tauri::command]
fn save_project(request: Request<'_>) -> Result<Option<String>, String> {
  save_bytes(request, "json", "編集データ", "digest.json")
}

fn main() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![save_audio, save_project])
    .run(tauri::generate_context!())
    .expect("Tauri initialization failed");
}
