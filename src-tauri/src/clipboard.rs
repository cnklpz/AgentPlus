//! Reads text from the system clipboard. The webview's own `navigator.clipboard.readText()`
//! asks for permission first (WebView2's prompt, macOS's Paste bubble).

use anyhow::Result;

/// The clipboard's text, "" when it holds none.
#[cfg(windows)]
pub fn read_text() -> Result<Option<String>> {
    use windows::Win32::Foundation::{HGLOBAL, HWND};
    use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard};
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

    const CF_UNICODETEXT: u32 = 13;

    /// Closes the clipboard however the read ends: left open, no program could use it.
    struct Opened;
    impl Drop for Opened {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    // Another program may hold it for a moment.
    let mut tries = 0;
    while let Err(e) = unsafe { OpenClipboard(HWND::default()) } {
        tries += 1;
        if tries == 10 {
            return Err(e.into());
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let _opened = Opened;
    unsafe {
        if IsClipboardFormatAvailable(CF_UNICODETEXT).is_err() {
            return Ok(Some(String::new()));
        }
        let mem = HGLOBAL(GetClipboardData(CF_UNICODETEXT)?.0);
        let p = GlobalLock(mem) as *const u16;
        if p.is_null() {
            return Err(windows::core::Error::from_win32().into());
        }
        let text = until_nul(std::slice::from_raw_parts(p, GlobalSize(mem) / 2));
        let _ = GlobalUnlock(mem);
        Ok(Some(text))
    }
}

/// UTF-16 text up to its terminator (the memory block may be longer).
#[cfg(any(windows, test))]
fn until_nul(s: &[u16]) -> String {
    String::from_utf16_lossy(&s[..s.iter().position(|&c| c == 0).unwrap_or(s.len())])
}

#[cfg(target_os = "macos")]
pub fn read_text() -> Result<Option<String>> {
    // Without a UTF-8 locale (an app started from Finder has none) pbpaste mangles non-ASCII text.
    let out = std::process::Command::new("/usr/bin/pbpaste").args(["-Prefer", "txt"]).env("LC_CTYPE", "UTF-8").output()?;
    if !out.status.success() {
        anyhow::bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(Some(String::from_utf8_lossy(&out.stdout).into_owned()))
}

/// None: not supported here, the page reads it itself.
#[cfg(not(any(windows, target_os = "macos")))]
pub fn read_text() -> Result<Option<String>> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_ends_at_the_terminator() {
        let utf16 = |s: &str| s.encode_utf16().collect::<Vec<_>>();
        assert_eq!(until_nul(&utf16("中文 a\r\n😀\0junk")), "中文 a\r\n😀");
        assert_eq!(until_nul(&utf16("no end")), "no end");
        assert_eq!(until_nul(&[]), "");
    }
}
