use crate::{desktop, settings};
use tauri::webview::NewWindowResponse;
use tauri::{
    App, Manager, PhysicalPosition, PhysicalSize, Rect, Webview, WebviewBuilder, WebviewUrl,
    WindowBuilder, WindowEvent, Wry,
};

// Use one shared pixel boundary at every scale. The strip never covers Pi Web's
// composer, terminal, status bar or scrollbars, even at fractional DPI.
fn layout(size: PhysicalSize<u32>, scale: f64) -> (Rect, Rect) {
    let bar = ((30.0 * scale).round() as u32).min(size.height);
    let split = size.height - bar;
    let rect = |top: u32, height| Rect {
        position: PhysicalPosition::new(0, top as i32).into(),
        size: PhysicalSize::new(size.width, height).into(),
    };
    (rect(0, split), rect(split, bar))
}

pub fn build(app: &App, content: WebviewBuilder<Wry>) -> tauri::Result<Webview> {
    let window = WindowBuilder::new(app, "main")
        .title("Pi Desktop")
        .inner_size(1280., 840.)
        .min_inner_size(720., 480.)
        .build()?;
    if let Err(error) = settings::install_shortcut(&window) {
        eprintln!("{error}");
        desktop::record(app.handle(), "Desktop settings shortcut unavailable");
    }
    let handle = app.handle().clone();
    let strip = WebviewBuilder::new("desktop-strip", WebviewUrl::App("strip.html".into()))
        .focused(false)
        .on_page_load(|view, payload| {
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                crate::updates::render(view.app_handle());
            }
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_navigation(move |url| match url.as_str() {
            "http://tauri.localhost/strip.html" | "tauri://localhost/strip.html" => true,
            "http://tauri.localhost/strip.html?settings"
            | "tauri://localhost/strip.html?settings" => {
                settings::show(&handle);
                false
            }
            _ => false,
        });
    let (top, bottom) = layout(window.inner_size()?, window.scale_factor()?);
    let page = window.add_child(content, top.position, top.size)?;
    let bar = window.add_child(strip, bottom.position, bottom.size)?;
    let content = page.clone();
    window.on_window_event(move |event| {
        let (size, scale) = match event {
            WindowEvent::Resized(size) => (*size, content.window().scale_factor().unwrap_or(1.)),
            WindowEvent::ScaleFactorChanged {
                scale_factor,
                new_inner_size,
                ..
            } => (*new_inner_size, *scale_factor),
            _ => return,
        };
        if size.width > 0 && size.height > 0 {
            let (top, bottom) = layout(size, scale);
            let _ = content.set_bounds(top);
            let _ = bar.set_bounds(bottom);
        }
    });
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn footer_is_flush_with_the_bottom_and_never_overlaps_content() {
        for (height, scale, expected) in
            [(480, 1., 30), (999, 1.25, 38), (1440, 2., 60), (0, 1., 0)]
        {
            let (page, strip) = layout(PhysicalSize::new(1234, height), scale);
            let boundary = height - expected;
            assert_eq!(page.size, PhysicalSize::new(1234, boundary).into());
            assert_eq!(
                strip.position,
                PhysicalPosition::new(0, boundary as i32).into()
            );
            assert_eq!(strip.size, PhysicalSize::new(1234, expected).into());
        }
    }
}
