#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request, Response};

#[derive(Default)]
struct ProjectAudio(Mutex<Option<PathBuf>>);

#[tauri::command]
async fn open_project(audio: tauri::State<'_, ProjectAudio>) -> Result<Option<serde_json::Value>, String> {
  let Some(file) = rfd::AsyncFileDialog::new()
    .add_filter("編集データ", &["json"])
    .pick_file().await else {
    return Ok(None);
  };
  let bytes = std::fs::read(file.path()).map_err(|e| e.to_string())?;
  let project: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
  *audio.0.lock().unwrap() = project.pointer("/source/name")
    .and_then(|value| value.as_str())
    .and_then(|name| source_path(file.path().parent()?, name));
  Ok(Some(project))
}

fn source_path(folder: &Path, name: &str) -> Option<PathBuf> {
  // source.name は同じフォルダ内のファイル名だけを受け付ける。
  if name.contains(['/', '\\', ':', '\0']) || Path::new(name).file_name()? != name {
    return None;
  }
  let path = folder.join(name);
  let metadata = path.symlink_metadata().ok()?;
  if !metadata.is_file() || metadata.is_symlink() {
    return None;
  }
  Some(path)
}

#[tauri::command]
async fn open_project_audio(audio: tauri::State<'_, ProjectAudio>) -> Result<Response, String> {
  let Some(path) = audio.0.lock().unwrap().take() else {
    return Ok(Response::new(Vec::<u8>::new()));
  };
  std::fs::read(path).map(Response::new).map_err(|e| e.to_string())
}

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
    .manage(ProjectAudio::default())
    .invoke_handler(tauri::generate_handler![open_project, open_project_audio, save_audio, save_project])
    .run(tauri::generate_context!())
    .expect("Tauri initialization failed");
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn only_resolves_files_next_to_project() {
    let folder = std::env::temp_dir().join(format!("digest-test-{}", std::process::id()));
    let nested = folder.join("nested");
    std::fs::create_dir_all(&nested).unwrap();
    let name = "第1回 収録.wav";
    let path = folder.join(name);
    std::fs::write(&path, b"test").unwrap();
    assert_eq!(source_path(&folder, name), Some(path.clone()));
    assert_eq!(source_path(&folder, "missing.wav"), None);
    assert_eq!(source_path(&folder, "nested"), None);
    assert_eq!(source_path(&nested, "../第1回 収録.wav"), None);
    assert_eq!(source_path(&nested, "..\\第1回 収録.wav"), None);
    assert_eq!(source_path(&nested, path.to_str().unwrap()), None);
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(nested).unwrap();
    std::fs::remove_dir(folder).unwrap();
  }
}
