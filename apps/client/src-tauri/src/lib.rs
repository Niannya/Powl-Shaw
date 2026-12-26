mod commands;
mod media;
mod native;
mod privacy;
mod reader;
mod reading_sync;
mod remote;
mod runtime;
mod sync;
use ps_reader_host::ReaderHost;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{
    Manager,
    ipc::{InvokeBody, Request},
};

fn safe_api_code(raw: &str) -> Option<String> {
    let mut parts = raw.split(':');
    let code = parts.next()?;
    if code.is_empty()
        || code.len() > 64
        || !code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
    {
        return None;
    }
    match (code, parts.next(), parts.next()) {
        ("rate_limited", Some(seconds), None)
            if !seconds.is_empty()
                && seconds.len() <= 10
                && seconds.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            Some(format!("{code}:{seconds}"))
        }
        (_, _, _) => Some(code.to_owned()),
    }
}

fn request_error_code(name: &str, error: &anyhow::Error) -> String {
    if error.is::<privacy::Locked>() {
        return "app_locked".into();
    }
    if let Some(api) = error.downcast_ref::<remote::ApiError>() {
        return safe_api_code(&api.0).unwrap_or_else(|| format!("{name}_failed"));
    }
    if matches!(
        name,
        "library_import_bytes"
            | "library_import_picker"
            | "library_import_folder"
            | "library_relink_file"
    ) {
        return native::import_error_code(error).into();
    }
    if let Some(error) = error.downcast_ref::<reqwest::Error>() {
        if let Some(status) = error.status() {
            return format!("http_{}", status.as_u16());
        }
        if error.is_timeout() {
            return "timeout".into();
        }
        return "network_error".into();
    }
    if error.chain().any(|cause| {
        matches!(
            cause.to_string().as_str(),
            "vault_error" | "Vault unavailable. Please retry."
        ) || cause.to_string().contains("keyring")
            || cause.to_string().contains("credential")
    }) {
        return "vault_error".into();
    }
    format!("{name}_failed")
}

#[cfg(debug_assertions)]
fn request_error_status(error: &anyhow::Error) -> Option<u16> {
    error
        .downcast_ref::<reqwest::Error>()
        .and_then(|error| error.status())
        .map(|status| status.as_u16())
}

#[derive(Default)]
struct State {
    client: Mutex<Option<commands::Client>>,
    backups: Mutex<sync::BackupSession>,
    privacy: Mutex<privacy::Access>,
    imports: Mutex<()>,
    sync: Mutex<()>,
    drive_auth: sync::DriveAuth,
    personal_only: Mutex<bool>,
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
    if webview.label() != "main" || !runtime::fits_request(args, limit) {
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
        app.state::<State>().execute(name, &args, &app)
    })
    .await
    .map_err(|_| "task_failed")?
    .map_err(|e| {
        let code = request_error_code(name, &e);
        #[cfg(debug_assertions)]
        eprintln!(
            "[powlshaw:{name}] code={code} status={}",
            request_error_status(&e)
                .map(|status| status.to_string())
                .unwrap_or_else(|| "none".into())
        );
        code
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
            .js_init_script(format!(
                "Object.defineProperty(window,'__PS_DESKTOP_OS__',{{value:'{}'}});\n{}",
                std::env::consts::OS,
                include_str!("window.js")
            ))
            .build(),
    );
    register(builder)
        .register_asynchronous_uri_scheme_protocol("psreader", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<State>();
                let resource = || state.privacy.lock().ok()?.resource_epoch();
                let result = {
                    let mut response = tauri::http::Response::builder();
                    if request.method() == "GET"
                        && let Some(epoch) = resource()
                        && let Ok(r) = state.host.handle(&request.uri().to_string())
                        && resource() == Some(epoch)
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
            runtime::foreground(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                runtime::foreground(window.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("startup failed")
}
#[cfg(all(test, desktop))]
mod tests;
