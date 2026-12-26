mod commands;
mod media;
mod native;
mod reader;
mod reading_sync;
mod remote;
mod sync;
use ps_reader_host::ReaderHost;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{
    Manager,
    ipc::{InvokeBody, Request},
};

#[derive(Default)]
struct State {
    client: Mutex<Option<commands::Client>>,
    drive_auth: sync::DriveAuth,
    host: Arc<ReaderHost>,
}

async fn dispatch(
    name: &'static str,
    webview: tauri::Webview,
    request: Request<'_>,
) -> Result<Value, String> {
    let InvokeBody::Json(args) = request.body() else {
        return Err("invalid_input".into());
    };
    let fields = fields(name).ok_or("invalid_command")?;
    if !args
        .as_object()
        .is_some_and(|obj| obj.keys().all(|key| fields.contains(&key.as_str())))
    {
        return Err("invalid_input".into());
    }
    let limit = match name {
        "media_save_png" | "media_share_png" | "media_copy_png" => 23 << 20,
        "fonts_import_custom" => 44 << 20,
        _ => 8 << 20,
    };
    if webview.label() != "main" || args.to_string().len() > limit {
        return Err("invalid_input".into());
    }
    let app = webview.app_handle().clone();
    let args = args.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if name == "chrome_apply" {
            return native::chrome(&app, &args["state"]);
        }
        if name == "back_intercept_set" {
            return native::back_intercept(&app, args["enabled"].as_bool().unwrap_or(false));
        }
        if matches!(name, "volume_turn_set" | "selection_menu_set") {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| anyhow::anyhow!("enabled"))?;
            return if name == "selection_menu_set" {
                native::selection_menu(&app, enabled)
            } else {
                native::volume_turn(&app, enabled)
            };
        }
        let state = app.state::<State>();
        // A token exchange can hold the client lock through multiple network calls.
        let generation = state.drive_auth.before_lock(name, &args)?;
        let mut guard = state.client.lock().map_err(|_| anyhow::anyhow!("locked"))?;
        if guard.is_none() {
            *guard = Some(commands::Client::open(&app, state.host.clone())?);
        }
        let client = guard.as_mut().unwrap();
        if let Some(generation) = generation {
            state.drive_auth.check(generation)?;
            if name == "byos_gdrive_start_auth" {
                return sync::start_auth(client, &app, generation);
            }
        }
        client.execute(name, &args, &app)
    })
    .await
    .map_err(|_| "task_failed")?
    .map_err(|e| {
        // Request errors may carry OAuth query strings or local paths.
        // Only return the public code to the webview.
        if let Some(code) = e.downcast_ref::<remote::ApiError>() {
            return code.to_string();
        }
        if matches!(
            name,
            "library_import_bytes"
                | "library_import_picker"
                | "library_import_folder"
                | "library_relink_file"
        ) {
            return native::import_error_code(&e).into();
        }
        if let Some(err) = e.downcast_ref::<reqwest::Error>() {
            if let Some(status) = err.status() {
                return format!("http_{}", status.as_u16());
            }
            if err.is_timeout() {
                return "timeout".into();
            }
            return "network_error".into();
        }
        let msg = e.to_string();
        if msg == "vault_error" || msg.contains("Vault") || msg.contains("keyring") {
            return "vault_error".into();
        }
        format!("{name}_failed")
    })
}
macro_rules! commands {
    ($($name:ident($($arg:literal),*)),+ $(,)?) => {
        fn fields(name:&str)->Option<&'static [&'static str]>{
            match name { $(stringify!($name)=>Some(&[$($arg),*]),)+ _=>None }
        }
        $(#[tauri::command]
        async fn $name(webview:tauri::Webview,request:Request<'_>)->Result<Value,String>{
            dispatch(stringify!($name),webview,request).await
        })+
        fn register(builder:tauri::Builder<tauri::Wry>)->tauri::Builder<tauri::Wry>{
            builder.invoke_handler(tauri::generate_handler![$($name),+])
        }
    }
}
include!("ipc.rs");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().manage(State::default());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(tauri_plugin_fs::init());
    #[cfg(not(target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_dialog::init());
    #[cfg(mobile)]
    let builder = builder.plugin(native::plugin());
    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("desktop-chrome")
            .js_init_script(include_str!("window.js"))
            .build(),
    );
    register(builder)
        .register_asynchronous_uri_scheme_protocol("psreader", |ctx, request, responder| {
            let host = ctx.app_handle().state::<State>().host.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let result = {
                    let mut response = tauri::http::Response::builder();
                    if request.method() == "GET"
                        && let Ok(r) = host.handle(&request.uri().to_string())
                    {
                        for (k, v) in r.headers {
                            response = response.header(k, v)
                        }
                        if r.body.mime.starts_with("font/") {
                            response = response.header("Access-Control-Allow-Origin", "*");
                        }
                        response
                            .header("Content-Type", r.body.mime)
                            .body(r.body.bytes)
                            .unwrap()
                    } else {
                        response
                            .status(404)
                            .header("Cache-Control", "no-store")
                            .body(Vec::new())
                            .unwrap()
                    }
                };
                responder.respond(result);
            });
        })
        .setup(|app| {
            let app = app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<State>();
                let mut guard = state.client.lock().unwrap();
                if guard.is_none() {
                    *guard = commands::Client::open(&app, state.host.clone()).ok();
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    if let Ok(mut g) = app.state::<State>().client.lock()
                        && let Some(c) = g.as_mut()
                    {
                        c.foreground(&app);
                    }
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("startup failed")
}
#[cfg(all(test, desktop))]
mod tests;
