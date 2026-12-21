//! UI injection for Codex.
//!
//! We start Codex with a local DevTools port and rewrite small expressions in the
//! UI bundle. Each patch is optional:
//! - Fast: Codex's UI hides the Fast option unless the auth method is "chatgpt":
//!   `isServiceTierAllowed = authMethod==="chatgpt" && !loading && requirements?.featureRequirements?.fast_mode!==false`
//!   We drop the auth check, keeping the admin switch (`fast_mode === false`) intact.
//!   Since 26.1007 the check is in the UI hook and in the request (see `patch_fast`);
//!   since 26.1016 both accept more sign-ins; since 26.1212 the hook's check is a helper.
//! - Full model names: the model-name formatter takes `stripGptPrefix` and turns
//!   "GPT-6 Sol" into "6 Sol" unless a Statsig gate (only granted to ChatGPT accounts)
//!   is on. We make it always return the full name.
//! - Quota: signed in with ChatGPT, an atom disables the composer's send button once
//!   the account's `rate_limit.allowed` is false and a usage window is at 0%. With the
//!   official sign-in mix the requests go to the relay, so we make it always false.
//! - Usage banners: the composer's usage-banner slot shows the account's limit banners
//!   (server-sent `rate_limit_upsell` ones like "You're out of Codex and Work usage", and
//!   the app's own warnings). Those are about the ChatGPT quota, not the relay, so we
//!   make the slot always show what it would without them. Since 26.1007 the thread
//!   composer's banners come from a lazily loaded chunk; we switch them off in its props,
//!   and since 26.1021 make the app-primary pieces it draws them with render nothing.
//! - Short model names: the opposite of full names, for the official sign-in mix. Signed
//!   in with ChatGPT, the Statsig gate above is on and names keep "GPT-"; we make every
//!   read of that gate false, so names are shortened just as with custom providers.
//! - Smoother scrolling: every button's ::before/::after has `will-change: transform`
//!   (since 26.1212 the pseudo-elements of checkboxes, radios, menu items and other
//!   controls), which makes each one its own compositor layer (400+ in a long thread),
//!   and updating them all made every scrolled frame slow. We add a style sheet that
//!   drops it from every pseudo-element (the press effect still animates) and, when
//!   Codex's own "Reduce motion" setting is on, stops the always-on pulses (the
//!   `animate-pulse` loading bar, and since 26.1212 loading blocks and pulse dots).
//! - Startup on network errors: Codex shows its loading screen until the Statsig SDK's
//!   first feature-flag fetch from ab.chatgpt.com ends, which takes the SDK's full 30 s
//!   deadline when the connection hangs (blocked rather than refused). We cut it to 3 s.
//! - Unlock sign-in features (the plugin directory for now): since 26.1212 the plugins
//!   page lists the remote `openai-curated-remote` marketplace, which only a ChatGPT
//!   sign-in gets, and hides the local `openai-curated` copy behind a Statsig gate. We
//!   turn the gate off.
//!
//! The patches live in different bundles (app-initial, app-primary); every bundle is
//! tried with every patch, and a patch is missing only when no bundle has it.
//!
//! The bundle responses are intercepted on reload (Fetch domain). The cache is off for the
//! reload: app-primary is otherwise often served from the memory cache, which never
//! reaches the interception. When no bundle request shows up the window is reloaded once
//! more with a longer wait. (Live-editing the loaded scripts is no option: Codex's
//! Chromium answers `Debugger.setScriptSource` with "functionality no longer available".)
//!
//! Since 26.1029 the UI is built with Rspack (see `Layout::Chunked`): a few entry chunks
//! and thousands of numbered chunks in `assets/async/`, imported as needed, with the code
//! the patches look for spread over several of them. Every chunk is intercepted, and once
//! the window has settled the connection stays open, so chunks imported later (opening a
//! thread, the settings) are patched too.

use crate::i18n::join;
use crate::process::Progress;
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use regex::Regex;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::VecDeque;
use std::sync::OnceLock;
use std::net::TcpStream;
use std::time::{Duration, Instant};
use tungstenite::{stream::MaybeTlsStream, Message, WebSocket};

/// Where the DevTools port is drawn from, at random each start: a fixed port is a known place
/// for other programs on this machine to find Codex's debug port. High, and below the range
/// most systems hand out for outgoing connections (one could take it before Codex binds it).
const PORTS: std::ops::RangeInclusive<u16> = 20000..=48999;
const FAST_MARK: &str = "/*agentplus-fast*/";
const NAMES_MARK: &str = "/*agentplus-names*/";
const QUOTA_MARK: &str = "/*agentplus-quota*/";
const BANNER_MARK: &str = "/*agentplus-banner*/";
const SHORT_MARK: &str = "/*agentplus-short*/";
const SMOOTH_MARK: &str = "/*agentplus-smooth*/";
const QUICK_MARK: &str = "/*agentplus-quick*/";
const PLUGINS_MARK: &str = "/*agentplus-plugins*/";
const BUNDLE_HINTS: [&str; 2] = ["app-initial-", "app-primary-"];
/// The first release with the chunked layout, for a window whose scripts don't tell yet.
const CHUNKED_SINCE: [u32; 2] = [26, 1029];
/// How long after a reload the first bundle request may take, and on the second try.
const FIRST_BUNDLE: Duration = Duration::from_secs(10);
const FIRST_BUNDLE_RETRY: Duration = Duration::from_secs(30);
/// Chunked layout: the window has settled once no chunk was requested for this long.
const QUIET: Duration = Duration::from_secs(3);
/// Largest DevTools message read. A response body comes base64-encoded in one frame, and
/// Codex's bundle outgrew tungstenite's 16 MiB frame default (~19 MB encoded).
const MAX_MESSAGE: usize = 256 << 20;

/// Which UI patches to apply.
#[derive(Clone, Copy, Default)]
pub struct Patches {
    pub fast: bool,
    pub full_names: bool,
    pub quota: bool,
    pub usage_banner: bool,
    pub short_names: bool,
    pub smooth_scroll: bool,
    pub quick_start: bool,
    pub local_plugins: bool,
    /// The running Codex release (`[26, 928]` for 26.928.1915.0): picks the shape of a patch
    /// made for it (see `by_version`). None = unknown, every shape is tried, oldest first.
    pub version: Option<[u32; 2]>,
}

/// The release part of a Codex version, `26.928.1915.0` → `[26, 928]`.
pub fn codex_version(v: &str) -> Option<[u32; 2]> {
    let mut parts = v.trim().split('.').map(|p| p.parse::<u32>().ok());
    Some([parts.next()??, parts.next()??])
}

impl Patches {
    /// These patches for the Codex release `version` (as `detect` reports it).
    pub fn for_codex(self, version: Option<&str>) -> Self {
        Self { version: version.and_then(codex_version), ..self }
    }

    pub fn any(self) -> bool {
        self.flags().contains(&true)
    }

    fn flags(self) -> [bool; 8] {
        [self.fast, self.full_names, self.quota, self.usage_banner, self.short_names, self.smooth_scroll, self.quick_start, self.local_plugins]
    }

    /// Display names, in the order `patch_source` applies them.
    fn names() -> [&'static str; 8] {
        [
            "Fast",
            crate::i18n::l("Full model names", "完整模型名"),
            crate::i18n::l("Send after quota runs out", "额度用完仍可发送"),
            crate::i18n::l("Hide usage banners", "隐藏用量提示横幅"),
            crate::i18n::l("Drop the GPT- prefix", "省略 GPT- 前缀"),
            crate::i18n::l("Smoother scrolling", "滚动优化"),
            crate::i18n::l("Startup on network errors", "启动网络异常优化"),
            crate::i18n::l("Unlock sign-in features", "解锁登录功能"),
        ]
    }

    fn wanted(self) -> Vec<&'static str> {
        self.flags().into_iter().zip(Self::names()).filter(|(on, _)| *on).map(|(_, n)| n).collect()
    }
}

/// A regex compiled once, on first use (patches run for every bundle of every window).
fn cached(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).unwrap())
}

/// The first match replaced, or None when there is none. Every replacement adds a marker,
/// so a match always changes the text.
fn replace_once(src: &str, re: &Regex, rep: impl regex::Replacer) -> Option<String> {
    match re.replacen(src, 1, rep) {
        Cow::Borrowed(_) => None,
        Cow::Owned(s) => Some(s),
    }
}

/// Every match of each regex replaced, or None when none of them matches. For the chunked
/// layout, where the pieces of one patch sit in different chunks: each chunk gets the
/// pieces it has.
fn replace_each(src: &str, edits: &[(&Regex, &str)]) -> Option<String> {
    let mut out: Option<String> = None;
    for (re, rep) in edits {
        if let Cow::Owned(s) = re.replace_all(out.as_deref().unwrap_or(src), *rep) {
            out = Some(s);
        }
    }
    out
}

/// Adapting a patch to a new Codex release adds a shape and keeps the older ones, each with
/// the first release it is for (oldest first): a release uses the newest shape that is not
/// newer than it, until the next shape. Only when the version is unknown is every shape
/// tried, oldest first.
pub(crate) fn by_version<T, R>(version: Option<[u32; 2]>, shapes: &[([u32; 2], T)], apply: impl Fn(&T) -> Option<R>) -> Option<R> {
    match version {
        Some(v) => shapes.iter().rev().find(|(since, _)| *since <= v).and_then(|(_, s)| apply(s)),
        None => shapes.iter().find_map(|(_, s)| apply(s)),
    }
}

/// Rewrites the Fast gate. Minified names change per release, so match on shape.
/// Since 26.1007 the requirements are turned into `{fast, ultrafast}` by a shared helper, and
/// the sign-in check sits in two places, both in app-initial: the UI hook
///   a=i?.authMethod===`chatgpt`||i?.authMethod===`personalAccessToken`,o=i?.authMethod??null
/// and the request, which drops the service tier for any other sign-in:
///   if(n!==`chatgpt`&&n!==`personalAccessToken`)return null;let r=await KPe(…);return e.query.setData(…
/// Both drop the sign-in check; the requirements (`configRequirements/read`, the admin
/// switch) are read for any sign-in. Either one alone would show Fast without sending it,
/// or the other way round, so it is both or nothing.
/// Since 26.1016 both checks accept more sign-ins, e.g. `||i?.authMethod===`amazonBedrock``
/// in the hook and `&&n!==`amazonBedrock`` in the request; any number of them is taken.
/// Since 26.1029 (chunked layout) strings are in double quotes and the request compares the
/// other way round:
///   p=h?.authMethod==="chatgpt"||h?.authMethod==="personalAccessToken"||…,g=h?.authMethod??null
///   if("chatgpt"!==n&&"personalAccessToken"!==n&&…)return null;let i=await (0,l.Wr)(e,t,…);return e.query.setData(
/// The hook is copied into many chunks and the request is in another one, so each is
/// patched wherever it is.
/// Since 26.1212 the hook's sign-in list is a helper of its module, exported next to the hook
/// (as `U`, and only used to decide on the service tier), and the request calls a module
/// member without `(0,…)`:
///   function d(e){return"chatgpt"===e||"personalAccessToken"===e||"amazonBedrock"===e}n.d(t,{},{B:function(e){…
///   if("chatgpt"!==n&&"personalAccessToken"!==n&&…)return null;let a=await l.G(e,t,{priority:"critical"});return e.query.setData(
/// The helper returns true for any sign-in.
fn patch_fast(src: &str, version: Option<[u32; 2]>) -> Option<String> {
    static GATE: OnceLock<Regex> = OnceLock::new();
    static HOOK: OnceLock<Regex> = OnceLock::new();
    static REQUEST: OnceLock<Regex> = OnceLock::new();
    static HOOK_LIST: OnceLock<Regex> = OnceLock::new();
    static REQUEST_LIST: OnceLock<Regex> = OnceLock::new();
    static HOOK_CHUNK: OnceLock<Regex> = OnceLock::new();
    static REQUEST_CHUNK: OnceLock<Regex> = OnceLock::new();
    static HOOK_HELPER: OnceLock<Regex> = OnceLock::new();
    static REQUEST_MEMBER: OnceLock<Regex> = OnceLock::new();
    enum Shape {
        /// Up to 26.1001: one expression with the auth check and `fast_mode`.
        Gate,
        /// Since 26.1007: the UI hook and the request check the sign-in on their own.
        Access,
        /// Since 26.1016: the same two checks, each with a longer list of sign-ins.
        AccessList,
        /// Since 26.1029: the same two checks, in separate chunks.
        Chunked,
        /// Since 26.1212: the hook's check is a helper function.
        Helper,
    }
    let shapes = [
        ([0, 0], Shape::Gate),
        ([26, 1007], Shape::Access),
        ([26, 1016], Shape::AccessList),
        (CHUNKED_SINCE, Shape::Chunked),
        ([26, 1212], Shape::Helper),
    ];
    by_version(version, &shapes, |shape| match shape {
        Shape::Gate => {
            let re = cached(&GATE, r"([\w$]+)=[\w$]+&&!([\w$]+)&&([\w$]+)!=null&&[\w$]+\?\.requirements\?\.featureRequirements\?\.fast_mode!==!1");
            replace_once(src, re, format!("${{1}}=!${{2}}&&${{3}}?.requirements?.featureRequirements?.fast_mode!==!1{FAST_MARK}"))
        }
        Shape::Access => {
            let hook = cached(
                &HOOK,
                r"([\w$]+)=[\w$]+\?\.authMethod===`chatgpt`\|\|[\w$]+\?\.authMethod===`personalAccessToken`(,[\w$]+=[\w$]+\?\.authMethod\?\?null)",
            );
            let request = cached(
                &REQUEST,
                r"if\([\w$]+!==`chatgpt`&&[\w$]+!==`personalAccessToken`\)return null;(let [\w$]+=await [\w$]+\([^;]{0,80};return [\w$]+\.query\.setData\()",
            );
            let src = replace_once(src, hook, format!("${{1}}=!0{FAST_MARK}${{2}}"))?;
            replace_once(&src, request, format!("if(!1)return null{FAST_MARK};${{1}}"))
        }
        Shape::AccessList => {
            let hook = cached(
                &HOOK_LIST,
                r"([\w$]+)=[\w$]+\?\.authMethod===`chatgpt`(?:\|\|[\w$]+\?\.authMethod===`\w+`)+(,[\w$]+=[\w$]+\?\.authMethod\?\?null)",
            );
            let request = cached(
                &REQUEST_LIST,
                r"if\([\w$]+!==`chatgpt`(?:&&[\w$]+!==`\w+`)+\)return null;(let [\w$]+=await [\w$]+\([^;]{0,80};return [\w$]+\.query\.setData\()",
            );
            let src = replace_once(src, hook, format!("${{1}}=!0{FAST_MARK}${{2}}"))?;
            replace_once(&src, request, format!("if(!1)return null{FAST_MARK};${{1}}"))
        }
        Shape::Chunked => {
            let hook = cached(
                &HOOK_CHUNK,
                r#"([\w$]+)=[\w$]+\?\.authMethod==="chatgpt"(?:\|\|[\w$]+\?\.authMethod==="\w+")+(,[\w$]+=[\w$]+\?\.authMethod\?\?null)"#,
            );
            let request = cached(
                &REQUEST_CHUNK,
                r#"if\("chatgpt"!==[\w$]+(?:&&"\w+"!==[\w$]+)+\)return null;(let [\w$]+=await (?:\(0,[\w$.]+\)|[\w$]+)\([^;]{0,80};return [\w$]+\.query\.setData\()"#,
            );
            let hook_rep = format!("${{1}}=!0{FAST_MARK}${{2}}");
            let request_rep = format!("if(!1)return null{FAST_MARK};${{1}}");
            replace_each(src, &[(hook, &hook_rep), (request, &request_rep)])
        }
        Shape::Helper => {
            let hook = cached(
                &HOOK_HELPER,
                r#"function ([\w$]+)\([\w$]+\)\{return"chatgpt"===[\w$]+(?:\|\|"\w+"===[\w$]+)+\}([\w$]+\.d\([\w$]+,\{\},\{B:function\()"#,
            );
            let request = cached(
                &REQUEST_MEMBER,
                r#"if\("chatgpt"!==[\w$]+(?:&&"\w+"!==[\w$]+)+\)return null;(let [\w$]+=await (?:\(0,[\w$.]+\)|[\w$.]+)\([^;]{0,80};return [\w$]+\.query\.setData\()"#,
            );
            let hook_rep = format!("function ${{1}}(){{return!0{FAST_MARK}}}${{2}}");
            let request_rep = format!("if(!1)return null{FAST_MARK};${{1}}");
            replace_each(src, &[(hook, &hook_rep), (request, &request_rep)])
        }
    })
}

/// Makes the model-name formatter ignore `stripGptPrefix`:
///   return t?r.replace(/^GPT-/iu,``):r  →  return r
/// Since 26.1029 the empty string is `""`.
fn patch_names(src: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = cached(&RE, r#"return [\w$]+\?[\w$]+\.replace\(/\^GPT-/iu,(?:``|"")\):([\w$]+)"#);
    replace_once(src, re, format!("return ${{1}}{NAMES_MARK}"))
}

/// Makes the "rate limit reached, block sending" atom return false up front:
///   ({get:e})=>{let t=e(Zx),n=e(iT).data;if(t.authMethod!==`chatgpt`||…||n.rate_limit?.allowed!==!1||…)return!1;…
///   → ({get:e})=>{return!1;let t=…
/// Since 26.1029 the atoms are module members and the check is the other way round:
///   ({get:e})=>{let t=e(a.PO),n=e(d.Ix).data;if("chatgpt"!==t.authMethod||…
fn patch_quota(src: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = cached(
        &RE,
        r#"\(\{get:([\w$]+)\}\)=>\{(let [\w$]+=[\w$]+\([\w$.]+\),[\w$]+=[\w$]+\([\w$.]+\)\.data;if\((?:[\w$]+\.authMethod!==`chatgpt`|"chatgpt"!==[\w$]+\.authMethod)[^;{}]{0,400}?\.rate_limit\?\.allowed!==!1)"#,
    );
    replace_once(src, re, format!("({{get:${{1}}}})=>{{return!1{QUOTA_MARK};${{2}}"))
}

/// Makes the composer's usage-banner slot return its fallback content right away:
///   N=F($v,_);if(!n)return u;let P=pYe({hasImageGenerationLimit:…
///   → N=F($v,_);if(!0)return u;let P=…
/// Since 26.924 the React compiler memoizes the call, so there is a cache check in between:
///   if(!n)return u;let P=i!=null,F;t[11]!==f||…?(F=dCt({hasImageGenerationLimit:P,…
/// Since 26.928 the slot and the banner logic are one component, whose `canShowUsageBanners`
/// prop already has an early return, placed right after the image-limit check:
///   E=T?.rate_limit_upsell?.banner_type===`image_generation_limit_reached`,D=J(Jy,f);if(!n)return c;let O;…
/// The early return already exists (for `canShowUsageBanners` off), so every hook before
/// it still runs as usual.
/// Since 26.1007 the thread composer takes its banners from a copy of that component in the
/// lazily loaded `usage-*.js` chunk, which loads too late to be intercepted. Its props are
/// built in app-primary, so we turn `canShowUsageBanners` off there, which takes the same
/// early return:
///   usageBannerProps:{canShowUsageBanners:Kt&&Un==null,…  →  canShowUsageBanners:!1&&Kt&&Un==null
/// The app-primary component is still used elsewhere (with `canShowUsageBanners:!0`), so it
/// keeps its patch too.
/// Since 26.1013 the React compiler memoizes those props, so they are built on their own and
/// passed as `usageBannerProps:$f`:
///   ($f={canShowUsageBanners:Xf,workCreditConversationId:Zf,…  →  canShowUsageBanners:!1&&Xf,…
/// Only that object literal is assigned (`={`); the component's destructuring follows a comma
/// and its other use passes `canShowUsageBanners:!0` as a JSX prop.
/// Since 26.1021 those props are built in lazily loaded chunks too (`composer-content`,
/// `chatgpt-announcement-candidates`), which load long after the interception ends. The
/// `usage` copy still draws its banners with components from app-primary, so we make those
/// render nothing, right after their props are read (the memo-cache hook before it always runs).
/// The server banner only does so where it's inline, with no `source` and no `renderContent`
/// (the sidebar alert passes `source:`sidebar_usage_alert``, the usage modal and popover
/// `renderContent`):
///   {banner:n,…,renderContent:u,…,source:f,…}=e,h=…,g=f===void 0?`rate_limit_upsell_banner`:f
///   → …}=e;if(f===void 0&&u==null)return null;let h=…
/// The running-low warning and the model-fallback notice are only used by the composer's
/// banners, so they always do:
///   {rateLimit:n,warningThreshold:r}=e,…  →  …=e;return null;let …
///   {banner:n,bannerKey:r,blockedModel:i,…}=e,…  →  the same
/// Since 26.1029 (chunked layout) the component and the pieces are in separate chunks, and
/// strings are in double quotes:
///   H=R?.rate_limit_upsell?.banner_type==="image_generation_limit_reached",z=…;if(!g)return k;
///   …,source:x,…}=e,R=void 0!==v&&v,I=…,M=void 0===x?"rate_limit_upsell_banner":x
/// so each one is patched wherever it is.
fn patch_banner(src: &str, version: Option<[u32; 2]>) -> Option<String> {
    static SLOT: OnceLock<Regex> = OnceLock::new();
    static COMPONENT: OnceLock<Regex> = OnceLock::new();
    static PROPS: OnceLock<Regex> = OnceLock::new();
    static MEMO_PROPS: OnceLock<Regex> = OnceLock::new();
    static UPSELL: OnceLock<Regex> = OnceLock::new();
    static WARNING: OnceLock<Regex> = OnceLock::new();
    static FALLBACK: OnceLock<Regex> = OnceLock::new();
    static COMPONENT_CHUNK: OnceLock<Regex> = OnceLock::new();
    static UPSELL_CHUNK: OnceLock<Regex> = OnceLock::new();
    enum Shape {
        /// Up to 26.924: the slot's early return, then the helper call (memoized since 26.924).
        Slot,
        /// Since 26.928: one component, its early return right after the image-limit check.
        Component,
        /// Since 26.1007: the component, and the props of its copy in the `usage` chunk.
        Props,
        /// Since 26.1013: the component, and the memoized props object of its copy.
        MemoProps,
        /// Since 26.1021: the component, and the app-primary pieces its copy draws with.
        Pieces,
        /// Since 26.1029: the component and the pieces, in separate chunks.
        Chunked,
    }
    let warning = || cached(&WARNING, r"(\{rateLimit:[\w$]+,warningThreshold:[\w$]+\}=[\w$]+),");
    let fallback = || cached(&FALLBACK, r"(\{banner:[\w$]+,bannerKey:[\w$]+,blockedModel:[\w$]+,[^{}]*\}=[\w$]+),");
    let component = |src: &str| {
        let re = cached(&COMPONENT, r"(`image_generation_limit_reached`[^;{}]{0,120};)if\(![\w$]+\)return ([\w$]+);");
        replace_once(src, re, format!("${{1}}if(!0)return ${{2}}{BANNER_MARK};"))
    };
    let shapes = [
        ([0, 0], Shape::Slot),
        ([26, 928], Shape::Component),
        ([26, 1007], Shape::Props),
        ([26, 1013], Shape::MemoProps),
        ([26, 1021], Shape::Pieces),
        (CHUNKED_SINCE, Shape::Chunked),
    ];
    by_version(version, &shapes, |shape| match shape {
        Shape::Slot => {
            let re = cached(&SLOT, r"if\(![\w$]+\)return ([\w$]+);(let [^{}]{0,300}?[\w$]+\(\{hasImageGenerationLimit:)");
            replace_once(src, re, format!("if(!0)return ${{1}}{BANNER_MARK};${{2}}"))
        }
        Shape::Component => component(src),
        Shape::Props => {
            let src = component(src)?;
            let re = cached(&PROPS, r"usageBannerProps:\{canShowUsageBanners:");
            replace_once(&src, re, format!("usageBannerProps:{{canShowUsageBanners:!1{BANNER_MARK}&&"))
        }
        Shape::MemoProps => {
            let src = component(src)?;
            let re = cached(&MEMO_PROPS, r"=\{canShowUsageBanners:([\w$]+),");
            replace_once(&src, re, format!("={{canShowUsageBanners:!1{BANNER_MARK}&&${{1}},"))
        }
        Shape::Pieces => {
            let src = component(src)?;
            let upsell = cached(
                &UPSELL,
                r"(\{banner:[\w$]+,[^{}]*?renderContent:([\w$]+),[^{}]*?source:([\w$]+),[^{}]*\}=[\w$]+),([^;]{0,80}?===void 0\?`rate_limit_upsell_banner`:)",
            );
            let src = replace_once(&src, upsell, format!("${{1}};if(${{3}}===void 0&&${{2}}==null)return null{BANNER_MARK};let ${{4}}"))?;
            let nothing = format!("${{1}};return null{BANNER_MARK};let ");
            let src = replace_once(&src, warning(), nothing.as_str())?;
            replace_once(&src, fallback(), nothing.as_str())
        }
        Shape::Chunked => {
            let component = cached(&COMPONENT_CHUNK, r#"("image_generation_limit_reached"[^;{}]{0,120};)if\(![\w$]+\)return ([\w$]+);"#);
            let upsell = cached(
                &UPSELL_CHUNK,
                r#"(\{banner:[\w$]+,[^{}]*?renderContent:([\w$]+),[^{}]*?source:([\w$]+),[^{}]*\}=[\w$]+),([^;]{0,120}?void 0===[\w$]+\?"rate_limit_upsell_banner":)"#,
            );
            let component_rep = format!("${{1}}if(!0)return ${{2}}{BANNER_MARK};");
            let upsell_rep = format!("${{1}};if(${{3}}===void 0&&${{2}}==null)return null{BANNER_MARK};let ${{4}}");
            let nothing = format!("${{1}};return null{BANNER_MARK};let ");
            replace_each(src, &[(component, &component_rep), (upsell, &upsell_rep), (warning(), &nothing), (fallback(), &nothing)])
        }
    })
}

/// Turns every read of the "keep the GPT- prefix" Statsig gate into false, keeping the
/// hook call so the component's hook order stays the same:
///   l=Y(Zd,`3849065407`)  →  l=(Y(Zd,`3849065407`),!1)
///   I=Y(b?Zd:!1,`3849065407`)  →  I=(Y(b?Zd:!1,`3849065407`),!1)
/// Since 26.1029 the hook is a module member:
///   l3=(0,s._U)(er.JW,"3849065407")  →  l3=((0,s._U)(er.JW,"3849065407"),!1)
/// Since 26.1212 the gate is an atom looked up in a family, read by an atom hook:
///   l=i.L(o.W(s.J,"3849065407"))  →  l=(i.L(o.W(s.J,"3849065407")),!1)
/// so the whole hook call is wrapped (the older shape would turn the atom into false).
fn patch_short(src: &str, version: Option<[u32; 2]>) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    static ATOM: OnceLock<Regex> = OnceLock::new();
    enum Shape {
        /// Up to 26.1211: a hook that takes the gate.
        Hook,
        /// Since 26.1212: an atom hook around the gate's atom.
        Atom,
    }
    let shapes = [([0, 0], Shape::Hook), ([26, 1212], Shape::Atom)];
    by_version(version, &shapes, |shape| {
        let (re, rep) = match shape {
            // Not right after a `.`: that is the 26.1212 family lookup, which has to stay an atom.
            Shape::Hook => (
                cached(&RE, r#"(^|[^\w$.])((?:\(0,[\w$]+\.[\w$]+\)|[\w$]+)\([^(),]{1,40},(?:`3849065407`|"3849065407")\))"#),
                format!("${{1}}(${{2}},!1{SHORT_MARK})"),
            ),
            Shape::Atom => (
                cached(&ATOM, r#"[\w$]+\.[\w$]+\([\w$]+\.[\w$]+\([^(),]{1,40},"3849065407"\)\)"#),
                format!("($0,!1{SHORT_MARK})"),
            ),
        };
        match re.replace_all(src, rep.as_str()) {
            Cow::Borrowed(_) => None,
            Cow::Owned(s) => Some(s),
        }
    })
}

/// Appends a style sheet to the bundle. Every bundle gets it, so the element id keeps it
/// to one per window.
fn patch_smooth(src: &str) -> Option<String> {
    // Up to 26.11 the layers came from `button::before/::after`; since 26.1212 they come from
    // the pseudo-elements of component classes (CheckMark-…, RadioIndicator-…, Option-…,
    // SelectControl-…), so every pseudo-element drops the hint. A running animation still
    // gets its layer from Chromium while it runs. Under reduced motion we also stop the
    // pulses that ignore it: `animate-pulse` before 26.1212, LoadingBlock and PulseIndicator
    // since (their class names end in a per-build hash).
    const CSS: &str = "*::before,*::after{will-change:auto!important}\
                       :root[data-reduced-motion=true] :is(.animate-pulse,[class*=LoadingBlock-],[class*=LoadingBlock-]>[class*=Background-]){animation:none!important}\
                       :root[data-reduced-motion=true] [class*=PulseIndicator-]::after{animation:none!important}";
    // On a new line: the bundle may end with a `//# sourceMappingURL` comment.
    Some(format!(
        "{src}\n;(()=>{{if(document.getElementById(`agentplus-smooth`))return;let s=document.createElement(`style`);s.id=`agentplus-smooth`;s.textContent=`{CSS}`;document.head.append(s)}})();{SMOOTH_MARK}\n"
    ))
}

/// Shortens how long the Statsig SDK waits for its first feature-flag fetch. Codex renders
/// nothing until it ends, and without a `networkTimeoutMs` the SDK gives it 30 s:
///   _getInitializeDeadline(e,t){if(e===s.Endpoint._initialize&&!0!==t&&null==this._netConfig.networkTimeoutMs)return Date.now()+3e4}
/// When ab.chatgpt.com can't be reached and the connection just hangs (a firewall that drops
/// the packets), the window stays on its loading screen for those 30 s. A refused connection
/// fails at once, so plain offline was never slow. On a working network the fetch takes well
/// under a second; past the deadline Codex starts with its cached or default flags and the
/// SDK refreshes them later.
fn patch_quick(src: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = cached(&RE, r"(_getInitializeDeadline\([\w$]+,[\w$]+\)\{if\([^{}]{1,200}\)return Date\.now\(\)\+)3e4\}");
    replace_once(src, re, format!("${{1}}3e3{QUICK_MARK}}}"))
}

/// Since 26.1212 the plugin directory comes from the `openai-curated-remote` marketplace,
/// which ChatGPT's servers fill only for a ChatGPT sign-in, while the `openai-curated` copy
/// Codex keeps locally is filtered out whenever the Statsig gate `4218407052`
/// (`curatedRemoteMarketplace`) is on. The gate is read as a hook, an atom and from a table
/// of gate names, in several chunks:
///   R=C.Z("4218407052")   let u="4218407052",d=…   curatedRemoteMarketplace:"4218407052"
/// Renaming it everywhere to a gate that doesn't exist makes every read false, without
/// touching any hook call, so the plugins page lists the local directory again.
fn patch_plugins(src: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = cached(&RE, r#""4218407052"|`4218407052`"#);
    match re.replace_all(src, format!("\"agentplus-off-4218407052\"{PLUGINS_MARK}").as_str()) {
        Cow::Borrowed(_) => None,
        Cow::Owned(s) => Some(s),
    }
}

/// Applies the wanted patches that aren't in `src` yet. Returns the patched source
/// (`None` when nothing changed) and the patches whose code couldn't be found.
pub fn patch_source(src: &str, want: Patches) -> (Option<String>, Vec<&'static str>) {
    type Patch = (&'static str, fn(&str, Option<[u32; 2]>) -> Option<String>);
    let patches: [Patch; 8] = [
        (FAST_MARK, patch_fast),
        (NAMES_MARK, |s, _| patch_names(s)),
        (QUOTA_MARK, |s, _| patch_quota(s)),
        (BANNER_MARK, patch_banner),
        (SHORT_MARK, patch_short),
        (SMOOTH_MARK, |s, _| patch_smooth(s)),
        (QUICK_MARK, |s, _| patch_quick(s)),
        (PLUGINS_MARK, |s, _| patch_plugins(s)),
    ];
    let mut out: Option<String> = None;
    let mut missing = vec![];
    for (i, ((mark, f), on)) in patches.into_iter().zip(want.flags()).enumerate() {
        let cur = out.as_deref().unwrap_or(src);
        if !on || cur.contains(mark) {
            continue;
        }
        match f(cur, want.version) {
            Some(s) => out = Some(s),
            None => missing.push(Patches::names()[i]),
        }
    }
    (out, missing)
}

/// Patches missing from every bundle seen so far (`acc` is `None` before the first one).
fn still_missing(acc: Option<Vec<&'static str>>, miss: Vec<&'static str>) -> Vec<&'static str> {
    match acc {
        None => miss,
        Some(a) => a.into_iter().filter(|m| miss.contains(m)).collect(),
    }
}

/// Every wanted patch missing means nothing was injected: that's an error.
fn check_missing(want: Patches, missing: Vec<&'static str>) -> Result<Vec<&'static str>> {
    if !missing.is_empty() && missing.len() == want.wanted().len() {
        Err(not_found(&missing))
    } else {
        Ok(missing)
    }
}

fn not_found(missing: &[&str]) -> anyhow::Error {
    anyhow!(tr!(
        "Couldn't find where to patch {} in the Codex UI code; the version may have changed",
        "在 Codex 界面代码里没找到「{}」的注入位置，可能是版本变了",
        join(missing)
    ))
}

/// Events kept for `next_event`; others (Network.* while the cache is off) are dropped.
fn buffered(msg: &Value) -> bool {
    msg.get("method").and_then(|m| m.as_str()) == Some("Fetch.requestPaused")
}

pub(crate) struct Session {
    ws: WebSocket<MaybeTlsStream<TcpStream>>,
    next: u64,
    events: VecDeque<Value>,
}

impl Session {
    /// Connects to a page's WebSocket, which must be on the debug port on this machine (the
    /// port's answer names it: whatever took the port could name any address). The connect and
    /// the handshake are bounded too, so a renderer that accepts but never answers can't hang
    /// a restart.
    pub(crate) fn open(url: &str, port: u16) -> Result<Self> {
        let u = url::Url::parse(url)?;
        let local = matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        if u.scheme() != "ws" || !local || u.port() != Some(port) {
            return Err(anyhow!(tr!("Unexpected debug target address: {url}", "调试目标地址不对：{url}")));
        }
        let addr = std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, port));
        let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3))?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        stream.set_write_timeout(Some(Duration::from_secs(5)))?;
        let config = tungstenite::protocol::WebSocketConfig {
            max_message_size: Some(MAX_MESSAGE),
            max_frame_size: Some(MAX_MESSAGE),
            ..Default::default()
        };
        let (ws, _) = tungstenite::client::client_with_config(url, MaybeTlsStream::Plain(stream), Some(config)).map_err(|e| match e {
            // Chromium's answer to a target id it no longer has ("No such target id: …").
            tungstenite::HandshakeError::Failure(tungstenite::Error::Http(r)) if r.status() == 500 => TargetGone.into(),
            e => anyhow!("{e}"),
        })?;
        if let MaybeTlsStream::Plain(s) = ws.get_ref() {
            s.set_read_timeout(Some(Duration::from_millis(400)))?;
        }
        Ok(Session { ws, next: 1, events: VecDeque::new() })
    }

    /// Reads one message; `None` on read timeout.
    fn read(&mut self) -> Result<Option<Value>> {
        match self.ws.read() {
            Ok(Message::Text(t)) => Ok(Some(serde_json::from_str(&t)?)),
            Ok(_) => Ok(None),
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub(crate) fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.next;
        self.next += 1;
        self.ws.send(Message::Text(json!({ "id": id, "method": method, "params": params }).to_string()))?;
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if let Some(msg) = self.read()? {
                if msg.get("id").and_then(|x| x.as_u64()) == Some(id) {
                    if let Some(err) = msg.get("error") {
                        return Err(anyhow!(tr!("{method} failed: {err}", "{method} 失败：{err}")));
                    }
                    return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
                }
                if buffered(&msg) {
                    self.events.push_back(msg);
                }
            }
        }
        Err(anyhow!(tr!("{method} timed out", "{method} 超时")))
    }

    fn next_event(&mut self, method: &str, deadline: Instant) -> Result<Option<Value>> {
        loop {
            if let Some(pos) = self.events.iter().position(|e| e.get("method").and_then(|m| m.as_str()) == Some(method)) {
                return Ok(self.events.remove(pos));
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
            if let Some(msg) = self.read()? {
                if buffered(&msg) {
                    self.events.push_back(msg);
                }
            }
        }
    }
}

/// `GET /json/<what>` on a debug port.
fn json_endpoint(port: u16, what: &str) -> Result<Value> {
    // Never through a proxy (HTTP_PROXY, the system setting): it would ask the proxy for its own loopback.
    let resp = reqwest::blocking::Client::builder().no_proxy().build()?.get(format!("http://127.0.0.1:{port}/json/{what}")).timeout(Duration::from_secs(2)).send()?;
    Ok(serde_json::from_str(&resp.text()?)?)
}

/// What the browser on a debug port says it is (`Browser`, `User-Agent`…).
pub(crate) fn browser(port: u16) -> Result<Value> {
    json_endpoint(port, "version")
}

/// The pages (windows) on a debug port.
pub(crate) fn targets(port: u16) -> Result<Vec<Value>> {
    let v = json_endpoint(port, "list")?;
    Ok(v.as_array().cloned().unwrap_or_default().into_iter().filter(|t| t.get("type").and_then(|x| x.as_str()) == Some("page")).collect())
}

/// Codex's windows.
fn page_targets(port: u16) -> Result<Vec<Value>> {
    Ok(targets(port)?.into_iter().filter(|t| t.get("url").and_then(|x| x.as_str()).map(|u| u.starts_with("app://")).unwrap_or(false)).collect())
}

/// The bundle a script URL belongs to. Only `.js` counts: each bundle has a same-named
/// `.css` that loads first and would otherwise mark the bundle as seen.
fn bundle_of(url: &str) -> Option<&'static str> {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    let file = path.rsplit('/').next().unwrap_or_default();
    if !file.ends_with(".js") {
        return None;
    }
    BUNDLE_HINTS.into_iter().find(|h| file.starts_with(h))
}

/// How a Codex release ships its UI scripts.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Layout {
    /// Up to 26.1021 (Vite): two named bundles, `app-initial-*` and `app-primary-*`.
    Named,
    /// Since 26.1029 (Rspack): a few entry chunks in `assets/`, and thousands of numbered
    /// chunks in `assets/async/` (and workers in `assets/workers/`) imported as needed.
    Chunked,
}

impl Layout {
    /// The layout a window's script URLs show, None when they show neither.
    fn of(urls: &[String]) -> Option<Layout> {
        if !bundles_in(urls).is_empty() {
            Some(Layout::Named)
        } else if urls.iter().any(|u| chunk_of(u).is_some()) {
            Some(Layout::Chunked)
        } else {
            None
        }
    }

    /// The layout of a Codex release (None = unknown: the named one, as before).
    fn of_version(version: Option<[u32; 2]>) -> Layout {
        if version.is_some_and(|v| v >= CHUNKED_SINCE) {
            Layout::Chunked
        } else {
            Layout::Named
        }
    }
}

/// A chunk of the chunked layout, named `<id>.<hash>.js` (`782259.9dd29a0a62.js`):
/// `Some(true)` for an entry chunk (right in `assets/`), `Some(false)` for one in
/// `assets/async/`. Other scripts (workers, `dotnet.js`, the named layout's
/// `detachedWindow-*.js`) aren't chunks.
fn chunk_of(url: &str) -> Option<bool> {
    let path = url.split(['?', '#']).next().unwrap_or_default();
    let (_, rest) = path.split_once("/assets/")?;
    let (dir, file) = rest.rsplit_once('/').unwrap_or(("", rest));
    let mut parts = file.split('.');
    let named = matches!(
        (parts.next(), parts.next(), parts.next(), parts.next()),
        (Some(id), Some(hash), Some("js"), None)
            if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) && !hash.is_empty() && hash.bytes().all(|b| b.is_ascii_hexdigit())
    );
    match dir {
        _ if !named => None,
        "" => Some(true),
        "async" => Some(false),
        _ => None,
    }
}

/// The patches for one chunk: smooth scrolling only goes into the entry chunks (it adds a
/// style sheet; the window loads them all, so one of them is enough).
fn for_chunk(want: Patches, entry: bool) -> Patches {
    Patches { smooth_scroll: want.smooth_scroll && entry, ..want }
}

/// Patches one paused chunk response and lets it through. Returns None when the request
/// isn't a chunk (let through as it is), else whether it was patched and the patches not
/// found in it (smooth scrolling counts as not found in an async chunk).
fn pass_chunk(s: &mut Session, p: &Value, want: Patches) -> Result<Option<(bool, Vec<&'static str>)>> {
    let Some(entry) = chunk_of(p["request"]["url"].as_str().unwrap_or("")) else {
        s.call("Fetch.continueRequest", json!({ "requestId": p["requestId"] }))?;
        return Ok(None);
    };
    let (patched, mut miss) = fulfill(s, p, for_chunk(want, entry))?;
    if want.smooth_scroll && !entry {
        miss.push(Patches::names()[5]);
    }
    Ok(Some((patched, miss)))
}

/// Patches one paused bundle response and lets it through. Returns whether it was patched,
/// and the patches not found in it.
fn fulfill(s: &mut Session, p: &Value, want: Patches) -> Result<(bool, Vec<&'static str>)> {
    let rid = p["requestId"].as_str().unwrap_or_default().to_string();
    let body = s.call("Fetch.getResponseBody", json!({ "requestId": rid }))?;
    let raw = body["body"].as_str().unwrap_or_default();
    let text = if body["base64Encoded"].as_bool().unwrap_or(false) {
        String::from_utf8(B64.decode(raw)?)?
    } else {
        raw.to_string()
    };
    let (patched, missing) = patch_source(&text, want);
    let changed = patched.is_some();
    match patched {
        Some(patched) => {
            let headers: Vec<Value> = p["responseHeaders"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|h| !h["name"].as_str().unwrap_or("").eq_ignore_ascii_case("content-length"))
                .collect();
            s.call("Fetch.fulfillRequest", json!({
                "requestId": rid,
                "responseCode": p["responseStatusCode"].as_u64().unwrap_or(200),
                "responseHeaders": headers,
                "body": B64.encode(patched.as_bytes()),
            }))?;
        }
        None => {
            s.call("Fetch.continueRequest", json!({ "requestId": rid }))?;
        }
    }
    Ok((changed, missing))
}

/// The outcome in one window.
struct Patched {
    /// Patches not found in any bundle of the window.
    missing: Vec<&'static str>,
    /// Every bundle was there (overlay windows only load app-initial).
    complete: bool,
}

/// The UI bundles among a window's script URLs, each once.
fn bundles_in(urls: &[String]) -> Vec<&'static str> {
    let mut out = vec![];
    for h in urls.iter().filter_map(|u| bundle_of(u)) {
        if !out.contains(&h) {
            out.push(h);
        }
    }
    out
}

/// The scripts the window has loaded so far: its script elements, and the modules it
/// imported (each gets a `modulepreload` link).
fn loaded_scripts(s: &mut Session) -> Result<Vec<String>> {
    let expr = "[...document.scripts].map(s=>s.src).concat([...document.querySelectorAll('link[rel=modulepreload]')].map(l=>l.href))";
    let r = s.call("Runtime.evaluate", json!({ "expression": expr, "returnByValue": true }))?;
    Ok(serde_json::from_value(r["result"]["value"].clone()).unwrap_or_default())
}

/// Intercepts the responses matching `patterns` and reloads the window, bypassing the cache
/// (see the module docs).
fn intercept_and_reload(s: &mut Session, patterns: Vec<Value>) -> Result<()> {
    s.call("Fetch.enable", json!({ "patterns": patterns }))?;
    s.call("Network.enable", json!({}))?;
    s.call("Network.setCacheDisabled", json!({ "cacheDisabled": true }))?;
    s.call("Page.reload", json!({ "ignoreCache": true }))?;
    Ok(())
}

fn stop_intercepting(s: &mut Session) {
    let _ = s.call("Fetch.disable", json!({}));
    let _ = s.call("Network.setCacheDisabled", json!({ "cacheDisabled": false }));
    let _ = s.call("Network.disable", json!({}));
}

/// Chunked layout: `Ok(None)` when no chunk request was seen within `first`. After the
/// first one (calling `waiting`), patches chunks until none was requested for `QUIET`, or
/// for `lazy` at most. The interception stays on when something was seen: the caller hands
/// the session to `keep_patching`.
fn via_fetch_chunks(s: &mut Session, want: Patches, first: Duration, lazy: Duration, waiting: &dyn Fn()) -> Result<Option<Patched>> {
    // `*.js*`: a query string may follow. Other files it matches (`.json`) are let through.
    intercept_and_reload(s, vec![json!({ "urlPattern": "*/assets/*.js*", "requestStage": "Response" })])?;
    let mut deadline = Instant::now() + first;
    let mut cap = None;
    let mut missing: Option<Vec<&'static str>> = None;
    let (mut seen, mut patched) = (0, 0);
    let result = (|| -> Result<()> {
        while let Some(ev) = s.next_event("Fetch.requestPaused", deadline)? {
            let Some((changed, miss)) = pass_chunk(s, &ev["params"], want)? else { continue };
            seen += 1;
            patched += usize::from(changed);
            missing = Some(still_missing(missing.take(), miss));
            let cap = *cap.get_or_insert_with(|| {
                waiting();
                Instant::now() + lazy
            });
            deadline = (Instant::now() + QUIET).min(cap);
        }
        Ok(())
    })();
    if result.is_err() || missing.is_none() {
        stop_intercepting(s);
    }
    result?;
    crate::applog::info("inject", format!("{seen} chunk(s) loaded, {patched} patched"));
    // Not complete: another window loads chunks of its own, so it gets the full wait too.
    Ok(missing.map(|missing| Patched { missing, complete: false }))
}

/// Chunked layout: keeps patching the chunks the window imports later (opening a thread,
/// the settings…) and on its own reloads, until the window or Codex closes and with it the
/// connection. Any error ends it, and closing the connection lets paused requests through.
fn keep_patching(mut s: Session, want: Patches, url: String) {
    let mut patched = 0;
    let end = loop {
        match s.next_event("Fetch.requestPaused", Instant::now() + Duration::from_secs(60)) {
            Ok(Some(ev)) => match pass_chunk(&mut s, &ev["params"], want) {
                Ok(Some((true, _))) => {
                    patched += 1;
                    crate::applog::info("inject", format!("{url}: patched a chunk loaded later ({})", ev["params"]["request"]["url"].as_str().unwrap_or("")));
                }
                Ok(_) => {}
                Err(e) => break e,
            },
            Ok(None) => {}
            Err(e) => break e,
        }
    };
    crate::applog::info("inject", format!("{url}: stopped patching chunks loaded later ({patched} patched): {end:#}"));
}

/// `Ok(None)` when no bundle request was seen within `first`. Stops once every bundle in
/// `expect` is through (all of them when `None`); after the first one, waits up to `lazy`
/// for the rest, calling `waiting` first.
fn via_fetch(s: &mut Session, want: Patches, expect: Option<&[&str]>, first: Duration, lazy: Duration, waiting: &dyn Fn()) -> Result<Option<Patched>> {
    let expect = expect.unwrap_or(&BUNDLE_HINTS);
    let patterns: Vec<Value> = BUNDLE_HINTS.iter().map(|h| json!({ "urlPattern": format!("*{h}*.js*"), "requestStage": "Response" })).collect();
    intercept_and_reload(s, patterns)?;
    let mut deadline = Instant::now() + first;
    let mut seen: Vec<&str> = vec![];
    let mut missing: Option<Vec<&'static str>> = None;
    let result = (|| -> Result<()> {
        while !expect.iter().all(|h| seen.contains(h)) {
            let Some(ev) = s.next_event("Fetch.requestPaused", deadline)? else { break };
            let p = &ev["params"];
            let Some(h) = bundle_of(p["request"]["url"].as_str().unwrap_or("")) else {
                s.call("Fetch.continueRequest", json!({ "requestId": p["requestId"] }))?;
                continue;
            };
            if !seen.contains(&h) {
                seen.push(h);
                // app-primary is imported lazily by app-initial once the app is up; right
                // after Codex starts that can take well over 10 s.
                if seen.len() == 1 {
                    deadline = Instant::now() + lazy;
                    waiting();
                }
            }
            let (_, miss) = fulfill(s, p, want)?;
            missing = Some(still_missing(missing.take(), miss));
        }
        Ok(())
    })();
    stop_intercepting(s);
    result?;
    Ok(missing.map(|missing| Patched { missing, complete: seen.len() == BUNDLE_HINTS.len() }))
}

/// The DevTools port to start Codex with: a random free one in [`PORTS`]. Ports in `avoid`
/// (ones that already failed) are skipped. A port can still be taken between here and Codex
/// binding it, or be reserved without showing it (Docker / WSL / Hyper-V): the caller then
/// retries with another (see `PortTimeout`).
pub fn pick_port(avoid: &[u16]) -> u16 {
    let random = std::iter::repeat_with(|| {
        let mut b = [0u8; 2];
        getrandom::getrandom(&mut b).ok()?;
        Some(PORTS.start() + u16::from_le_bytes(b) % (PORTS.end() - PORTS.start() + 1))
    })
    .flatten()
    .take(64);
    pick_from(random, avoid)
}

/// The first candidate that is free and not in `avoid`, else one the system picks.
fn pick_from(candidates: impl IntoIterator<Item = u16>, avoid: &[u16]) -> u16 {
    use std::net::{Ipv4Addr, TcpListener};
    if let Some(p) = candidates.into_iter().find(|p| !avoid.contains(p) && port_free(*p)) {
        return p;
    }
    let os = || TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).and_then(|l| l.local_addr()).map(|a| a.port()).ok();
    let p = (0..5).find_map(|_| os().filter(|p| !avoid.contains(p))).unwrap_or(*PORTS.start());
    crate::applog::warn("inject", format!("no free debug port found at random, using {p}"));
    p
}

/// Nothing uses port `p` on loopback: it can be bound on 127.0.0.1 (a port another program
/// holds, or one the system reserves, can't be), and nothing answers on it, on 127.0.0.1 (a
/// program listening on every address may not block the bind on Windows) or on [::1].
fn port_free(p: u16) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
    let answers = |a: SocketAddr| TcpStream::connect_timeout(&a, Duration::from_millis(200)).is_ok();
    TcpListener::bind((Ipv4Addr::LOCALHOST, p)).is_ok() && !answers(SocketAddr::from((Ipv4Addr::LOCALHOST, p))) && !answers(SocketAddr::from((Ipv6Addr::LOCALHOST, p)))
}

/// The debug port never came up: another program may hold it (Docker, WSL and Hyper-V
/// reserve port blocks), so the caller can retry with another port.
#[derive(Debug)]
pub struct PortTimeout(pub u16, pub Duration);

impl std::fmt::Display for PortTimeout {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (port, secs) = (self.0, self.1.as_secs());
        f.write_str(&tr!("Couldn't connect to Codex's debug port {port} within {secs} seconds", "{secs} 秒内没有连上 Codex 的调试端口 {port}"))
    }
}

impl std::error::Error for PortTimeout {}

/// The debug target closed between being listed and being connected to.
#[derive(Debug)]
pub(crate) struct TargetGone;

impl std::fmt::Display for TargetGone {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(crate::i18n::l(
            "The Codex window closed before it could be patched. Restart Codex to try again",
            "Codex 窗口在注入前关闭了。请重启 Codex 再试",
        ))
    }
}

impl std::error::Error for TargetGone {}

/// Tries to connect this many times to a window that was replaced.
const REOPEN_TRIES: u32 = 6;

/// Connects to a window. One replaced since it was listed (Codex 26.1103 swaps its first
/// window while starting, so the listed target id is gone) is looked up again by URL,
/// skipping the targets in `taken`. `Ok(None)`: it stayed gone.
fn open_window(port: u16, page: Value, taken: &[String], pause: Duration) -> Result<Option<(Session, Value)>> {
    let mut page = page;
    for _ in 0..REOPEN_TRIES {
        let ws = page["webSocketDebuggerUrl"].as_str().ok_or_else(|| anyhow!(crate::i18n::l("Debug target has no WebSocket URL", "调试目标缺少 WebSocket 地址")))?;
        match Session::open(ws, port) {
            Ok(s) => return Ok(Some((s, page))),
            Err(e) if e.is::<TargetGone>() => {}
            Err(e) => return Err(e),
        }
        crate::process::pause(pause)?;
        // Between the old window closing and the new one being listed, try the old one again.
        let url = page["url"].as_str().unwrap_or_default().to_string();
        if let Some(p) = page_targets(port)?.into_iter().find(|p| p["url"].as_str() == Some(url.as_str()) && !taken.iter().any(|t| p["id"].as_str() == Some(t.as_str()))) {
            page = p;
        }
    }
    Ok(None)
}

/// How many times the patching starts over when Codex drops the connection before any window
/// was patched.
const LOST_RETRIES: u32 = 2;
/// How long the windows may take to show up again after a dropped connection.
const LOST_WAIT: Duration = Duration::from_secs(15);

/// The connection to a window ended under us: the window reloaded, was replaced, or its
/// renderer went away. Since 26.1215 Codex sometimes does that right after our reload (on
/// macOS the connection is reset about a second after `Page.reload`), and the window that
/// replaces it can be patched like any other.
fn connection_lost(e: &anyhow::Error) -> bool {
    use std::io::ErrorKind;
    use tungstenite::error::ProtocolError;
    e.chain().any(|c| match c.downcast_ref::<tungstenite::Error>() {
        Some(tungstenite::Error::ConnectionClosed | tungstenite::Error::AlreadyClosed) => true,
        Some(tungstenite::Error::Protocol(ProtocolError::ResetWithoutClosingHandshake)) => true,
        Some(tungstenite::Error::Io(io)) => {
            matches!(io.kind(), ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted | ErrorKind::BrokenPipe | ErrorKind::UnexpectedEof)
        }
        _ => false,
    })
}

/// The Codex windows on the debug port, once there are any; None when there are none within `wait`.
fn wait_for_windows(port: u16, wait: Duration) -> Result<Option<Vec<Value>>> {
    let t0 = Instant::now();
    loop {
        if let Ok(p) = page_targets(port) {
            if !p.is_empty() {
                return Ok(Some(p));
            }
        }
        if t0.elapsed() > wait {
            return Ok(None);
        }
        crate::process::pause(Duration::from_millis(500))?;
    }
}

/// Waits for Codex windows on the debug port and patches each one. When the connection is
/// lost before any window was patched (see `connection_lost`), starts over with the windows
/// there are then.
pub fn inject(port: u16, port_wait: Duration, want: Patches, on: &dyn Fn(Progress)) -> Result<String> {
    on(Progress::step("port", "active", Some(port.to_string())));
    let t0 = Instant::now();
    let Some(mut pages) = wait_for_windows(port, port_wait)? else {
        return Err(PortTimeout(port, port_wait).into());
    };
    on(Progress::step("port", "done", Some(tr!("{} window(s)", "{} 个窗口", pages.len()))));
    crate::applog::info("inject", format!("debug port up after {:.1}s, {} window(s)", t0.elapsed().as_secs_f32(), pages.len()));
    let mut tries = 0;
    loop {
        let mut patched = 0;
        match patch_windows(port, pages, want, on, &mut patched) {
            Err(e) if patched == 0 && tries < LOST_RETRIES && connection_lost(&e) => {
                tries += 1;
                crate::applog::warn("inject", format!("connection to the Codex window lost before it was patched ({e:#}); starting over ({tries}/{LOST_RETRIES})"));
                on(Progress::step("patch", "active", Some(crate::i18n::l("The Codex window reloaded; patching it again", "Codex 窗口重新加载了，正在重新注入").into())));
                pages = match wait_for_windows(port, LOST_WAIT)? {
                    Some(p) => p,
                    None => return Err(e),
                };
            }
            r => return r,
        }
    }
}

/// Patches the windows `pages` lists (or the ones there are once the first render settled);
/// `patched` counts the windows patched so far.
fn patch_windows(port: u16, pages: Vec<Value>, want: Patches, on: &dyn Fn(Progress), patched: &mut usize) -> Result<String> {
    // Let the first render settle before reloading.
    on(Progress::step("patch", "active", Some(crate::i18n::l("Waiting for the UI to load", "等待界面加载").into())));
    crate::process::pause(Duration::from_secs(2))?;
    // Windows may have been replaced or opened meanwhile (Codex 26.1103 swaps its first one).
    let mut pages = match page_targets(port) {
        Ok(p) if !p.is_empty() => p,
        _ => pages,
    };
    // Main windows first: overlay windows never load app-primary, so once a main window
    // has had every bundle there's no point waiting long for it elsewhere.
    pages.sort_by_key(|p| p["url"].as_str().unwrap_or("").contains('?'));
    let mut lazy = Duration::from_secs(40);
    let total = pages.len();
    let mut done = vec![];
    let mut taken: Vec<String> = vec![];
    let mut missing: Option<Vec<&'static str>> = None;
    for (i, page) in pages.into_iter().enumerate() {
        // A window being patched is finished first: its requests are paused until then.
        crate::process::check_cancel()?;
        let t1 = Instant::now();
        on(Progress::step("patch", "active", Some(tr!("Window {}/{}", "窗口 {}/{}", i + 1, total))));
        let main = !page["url"].as_str().unwrap_or_default().contains('?');
        let listed = page["url"].as_str().unwrap_or_default().to_string();
        let Some((mut s, page)) = open_window(port, page, &taken, Duration::from_millis(500))? else {
            // A secondary window may close on its own; the main one is needed.
            if main {
                return Err(TargetGone.into());
            }
            crate::applog::info("inject", format!("{listed}: window closed before it could be patched, skipped"));
            continue;
        };
        taken.extend(page["id"].as_str().map(str::to_string));
        let url = page["url"].as_str().unwrap_or_default();
        let scripts = loaded_scripts(&mut s)?;
        // The main window may not show its scripts yet: then the release tells.
        let Some(layout) = Layout::of(&scripts).or(main.then(|| Layout::of_version(want.version))) else {
            crate::applog::info("inject", format!("{url}: no UI script loaded, skipped"));
            continue;
        };
        // A secondary window (overlay, detached) only ever loads what it has already: reload it
        // just for those, and not at all without any. Waiting for the rest took 5-10 s each.
        // The main window may not have imported app-primary yet, so it waits for both.
        let expect = if main { None } else { Some(bundles_in(&scripts)) };
        let waiting = || on(Progress::step("patch", "active", Some(tr!("Window {}/{}: waiting for the rest of the UI scripts", "窗口 {}/{}：等待其余界面脚本加载", i + 1, total))));
        let fetch = |s: &mut Session, first| match layout {
            Layout::Named => via_fetch(s, want, expect.as_deref(), first, lazy, &waiting),
            Layout::Chunked => via_fetch_chunks(s, want, first, lazy, &waiting),
        };
        let mut fetched = fetch(&mut s, FIRST_BUNDLE)?;
        if fetched.is_none() {
            let loaded = Layout::of(&loaded_scripts(&mut s)?);
            if loaded.is_none() {
                crate::applog::info("inject", format!("{url}: no bundle request seen and no UI script loaded, skipped"));
                continue;
            }
            // A busy renderer (right after Codex starts, on a slow machine) can take longer
            // than FIRST_BUNDLE to request the bundles again: reload once more, waiting longer.
            crate::applog::warn("inject", format!("{url}: no bundle request seen within {}s of the reload ({loaded:?} layout), reloading again", FIRST_BUNDLE.as_secs()));
            on(Progress::step("patch", "active", Some(tr!("Window {}/{}: reloading again", "窗口 {}/{}：再次重新加载", i + 1, total))));
            fetched = fetch(&mut s, FIRST_BUNDLE_RETRY)?;
        }
        crate::applog::info("inject", format!("{url}: {} in {:.1}s ({layout:?} layout)", if fetched.is_some() { "patched" } else { "no bundle request seen" }, t1.elapsed().as_secs_f32()));
        if layout == Layout::Chunked && fetched.is_some() {
            let url = url.to_string();
            std::thread::spawn(move || keep_patching(s, want, url));
        }
        let Some(r) = fetched else {
            return Err(anyhow!(tr!(
                "Codex didn't reload its UI scripts within {}s, so the UI couldn't be patched. Restart Codex to try again",
                "Codex 在 {} 秒内没有重新加载界面脚本，界面没能注入。请重启 Codex 再试",
                FIRST_BUNDLE_RETRY.as_secs()
            )));
        };
        done.push(crate::i18n::l("response interception", "响应拦截"));
        *patched += 1;
        if r.complete {
            lazy = Duration::from_secs(5);
        }
        // Found in any window counts: the overlay lacking the composer's code is fine.
        missing = Some(still_missing(missing.take(), r.missing));
    }
    let Some(missing) = missing else {
        return Err(anyhow!(crate::i18n::l("Codex UI script not found", "没有找到 Codex 界面脚本")));
    };
    let missing = check_missing(want, missing)?;
    let what: Vec<&str> = want.wanted().into_iter().filter(|w| !missing.contains(w)).collect();
    on(if missing.is_empty() {
        Progress::step("patch", "done", Some(join(&what)))
    } else {
        Progress::step("patch", "warn", Some(tr!("Not found: {}", "没找到：{}", join(&missing))))
    });
    let mut msg = tr!("UI patched: {} ({}; {} window(s))", "界面已注入：{}（{}，{} 个窗口）", join(&what), join(&done), done.len());
    if !missing.is_empty() {
        msg.push_str(&tr!("; couldn't find where to patch {}, the Codex version may have changed", "；没找到「{}」的注入位置，可能是 Codex 版本变了", join(&missing)));
    }
    Ok(msg)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn free_port() -> u16 {
        std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port()
    }

    #[test]
    fn a_reply_larger_than_16_mib_is_read() {
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let body = "A".repeat(20 << 20);
        let sent = body.clone();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut ws = tungstenite::accept(stream).unwrap();
            let req: Value = serde_json::from_str(ws.read().unwrap().to_text().unwrap()).unwrap();
            let reply = json!({ "id": req["id"], "result": { "body": sent } });
            ws.send(Message::Text(reply.to_string())).unwrap();
        });
        let mut s = Session::open(&format!("ws://127.0.0.1:{port}/devtools/page/x"), port).unwrap();
        let got = s.call("Fetch.getResponseBody", json!({})).unwrap();
        assert_eq!(got["body"].as_str().map(str::len), Some(body.len()));
        server.join().unwrap();
    }

    /// A debug port whose `/json/list` answers `list()` (asked again on every request) and
    /// whose WebSocket handshake succeeds only for target ids in `live()`.
    fn fake_debug_port(list: impl Fn() -> Vec<&'static str> + Send + 'static, live: impl Fn(&str) -> bool + Send + 'static) -> u16 {
        use std::io::Write;
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut head = [0u8; 512];
                let n = stream.peek(&mut head).unwrap();
                let line = String::from_utf8_lossy(&head[..n]).lines().next().unwrap_or_default().to_string();
                let path = line.split(' ').nth(1).unwrap_or_default().to_string();
                if path == "/json/list" {
                    let pages: Vec<Value> = list()
                        .into_iter()
                        .map(|id| json!({ "id": id, "type": "page", "url": "app://-/index.html", "webSocketDebuggerUrl": format!("ws://127.0.0.1:{port}/devtools/page/{id}") }))
                        .collect();
                    let body = Value::from(pages).to_string();
                    let _ = std::io::Read::read(&mut stream, &mut head);
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                } else if let Some(id) = path.strip_prefix("/devtools/page/") {
                    if live(id) {
                        std::thread::spawn(move || {
                            let mut ws = tungstenite::accept(stream).unwrap();
                            while ws.read().is_ok() {}
                        });
                    } else {
                        let _ = std::io::Read::read(&mut stream, &mut head);
                        let body = format!("No such target id: {id}");
                        let _ = write!(stream, "HTTP/1.1 500 Internal Server Error\r\nContent-Length:{}\r\nContent-Type:text/html\r\n\r\n{body}", body.len());
                    }
                }
            }
        });
        port
    }

    fn listed(port: u16, id: &str) -> Value {
        json!({ "id": id, "url": "app://-/index.html", "webSocketDebuggerUrl": format!("ws://127.0.0.1:{port}/devtools/page/{id}") })
    }

    #[test]
    fn a_gone_target_is_reported_as_such() {
        let port = fake_debug_port(Vec::new, |_| false);
        let e = Session::open(&format!("ws://127.0.0.1:{port}/devtools/page/OLD"), port).err().unwrap();
        assert!(e.is::<TargetGone>(), "{e}");
    }

    #[test]
    fn a_replaced_window_is_found_again_by_url() {
        let port = fake_debug_port(|| vec!["NEW"], |id| id == "NEW");
        let (_, page) = open_window(port, listed(port, "OLD"), &[], Duration::ZERO).unwrap().unwrap();
        assert_eq!(page["id"], "NEW");
    }

    #[test]
    fn a_window_listed_late_is_waited_for() {
        let asked = std::sync::Arc::new(std::sync::atomic::AtomicU32::new(0));
        let n = asked.clone();
        // Not listed yet the first two times.
        let port = fake_debug_port(move || if n.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < 2 { vec![] } else { vec!["NEW"] }, |id| id == "NEW");
        let (_, page) = open_window(port, listed(port, "OLD"), &[], Duration::ZERO).unwrap().unwrap();
        assert_eq!(page["id"], "NEW");
        assert!(asked.load(std::sync::atomic::Ordering::SeqCst) >= 3);
    }

    #[test]
    fn a_closed_window_or_one_already_taken_is_not_opened() {
        let port = fake_debug_port(Vec::new, |_| false);
        assert!(open_window(port, listed(port, "OLD"), &[], Duration::ZERO).unwrap().is_none());
        // The only window with that URL is one already patched in this run.
        let port = fake_debug_port(|| vec!["DONE"], |id| id == "DONE");
        assert!(open_window(port, listed(port, "OLD"), &["DONE".into()], Duration::ZERO).unwrap().is_none());
    }

    /// A Codex of the chunked layout on a debug port, with one window. The first `drops`
    /// windows close the connection without a closing handshake when reloaded (as 26.1215 does
    /// on macOS), and a new window is listed in their place; the next one loads one chunk with
    /// `chunk` as its body. Returns the port and the bodies the chunk was let through with.
    fn fake_codex(drops: u32, chunk: &'static str) -> (u16, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use std::io::Write;
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::sync::{Arc, Mutex};
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let generation = Arc::new(AtomicU32::new(0));
        let served = Arc::new(Mutex::new(vec![]));
        let out = served.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut head = [0u8; 512];
                let n = stream.peek(&mut head).unwrap();
                let line = String::from_utf8_lossy(&head[..n]).lines().next().unwrap_or_default().to_string();
                let path = line.split(' ').nth(1).unwrap_or_default().to_string();
                let current = generation.load(Ordering::SeqCst);
                if path == "/json/list" {
                    let body = json!([{ "id": format!("W{current}"), "type": "page", "url": "app://-/index.html", "webSocketDebuggerUrl": format!("ws://127.0.0.1:{port}/devtools/page/W{current}") }]).to_string();
                    let _ = std::io::Read::read(&mut stream, &mut head);
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                    continue;
                }
                let (generation, served) = (generation.clone(), served.clone());
                std::thread::spawn(move || {
                    let mut ws = tungstenite::accept(stream).unwrap();
                    let reply = |ws: &mut WebSocket<TcpStream>, id: &Value, result: Value| ws.send(Message::Text(json!({ "id": id, "result": result }).to_string())).unwrap();
                    while let Ok(msg) = ws.read() {
                        let Ok(text) = msg.to_text() else { continue };
                        let Ok(req) = serde_json::from_str::<Value>(text) else { continue };
                        let id = &req["id"];
                        match req["method"].as_str().unwrap_or_default() {
                            "Runtime.evaluate" => reply(&mut ws, id, json!({ "result": { "value": [] } })),
                            "Page.reload" if current < drops => {
                                // The window goes away: no reply, no close frame.
                                generation.fetch_add(1, Ordering::SeqCst);
                                return;
                            }
                            "Page.reload" => {
                                reply(&mut ws, id, json!({}));
                                let paused = json!({ "method": "Fetch.requestPaused", "params": { "requestId": "R1", "request": { "url": "app://-/assets/async/123.abc.js" }, "responseStatusCode": 200, "responseHeaders": [] } });
                                ws.send(Message::Text(paused.to_string())).unwrap();
                            }
                            "Fetch.getResponseBody" => reply(&mut ws, id, json!({ "body": chunk, "base64Encoded": false })),
                            "Fetch.fulfillRequest" => {
                                let body = B64.decode(req["params"]["body"].as_str().unwrap_or_default()).unwrap();
                                served.lock().unwrap().push(String::from_utf8(body).unwrap());
                                reply(&mut ws, id, json!({}));
                            }
                            "Fetch.continueRequest" => {
                                served.lock().unwrap().push(chunk.to_string());
                                reply(&mut ws, id, json!({}));
                            }
                            _ => reply(&mut ws, id, json!({})),
                        }
                    }
                });
            }
        });
        (port, out)
    }

    const FAST_HOOK_1215: &str = r#"var u=t("Wuyk");function d(e){return"chatgpt"===e||"personalAccessToken"===e||"amazonBedrock"===e}t.d(l,{},{B:function(e){return d(e)},U:d})"#;

    #[test]
    fn a_window_that_drops_the_connection_on_reload_is_patched_again() {
        let (port, served) = fake_codex(1, FAST_HOOK_1215);
        let want = Patches { version: codex_version("26.1215.41732.0"), ..FAST };
        let msg = inject(port, Duration::from_secs(5), want, &|_| {}).unwrap();
        assert!(msg.contains("Fast"), "{msg}");
        let served = served.lock().unwrap();
        assert_eq!(served.len(), 1);
        assert!(served[0].contains("function d(){return!0/*agentplus-fast*/}"), "{}", served[0]);
    }

    #[test]
    fn a_window_that_keeps_dropping_the_connection_fails_the_restart() {
        let (port, served) = fake_codex(LOST_RETRIES + 1, FAST_HOOK_1215);
        let want = Patches { version: codex_version("26.1215.41732.0"), ..FAST };
        let e = inject(port, Duration::from_secs(5), want, &|_| {}).unwrap_err();
        assert!(connection_lost(&e), "{e:#}");
        assert!(served.lock().unwrap().is_empty());
    }

    #[test]
    fn only_a_lost_connection_counts_as_one() {
        use tungstenite::error::ProtocolError;
        let lost = |e: tungstenite::Error| connection_lost(&anyhow::Error::from(e));
        assert!(lost(tungstenite::Error::Protocol(ProtocolError::ResetWithoutClosingHandshake)));
        assert!(lost(tungstenite::Error::ConnectionClosed));
        assert!(lost(tungstenite::Error::Io(std::io::ErrorKind::ConnectionReset.into())));
        // Still found under context.
        assert!(connection_lost(&anyhow::Error::from(tungstenite::Error::AlreadyClosed).context("Page.reload")));
        assert!(!lost(tungstenite::Error::Io(std::io::ErrorKind::TimedOut.into())));
        assert!(!connection_lost(&anyhow!("Fetch.enable failed")));
        assert!(!connection_lost(&TargetGone.into()));
    }

    #[test]
    fn a_random_port_is_free_and_in_range() {
        let picks: Vec<u16> = (0..5).map(|_| pick_port(&[])).collect();
        for p in &picks {
            assert!(PORTS.contains(p), "{p}");
            assert!(std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, *p)).is_ok(), "{p} is taken");
        }
        assert!(picks.windows(2).any(|w| w[0] != w[1]), "not the same port every time: {picks:?}");
    }

    #[test]
    fn taken_and_failed_ports_are_skipped() {
        let held4 = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let taken4 = held4.local_addr().unwrap().port();
        // Taken on [::1] only: still not free (a client on "localhost" could reach it).
        // Only where [::1] can be reached at all: a VPN's TUN mode (sing-box) may refuse it, and
        // then no client could reach the port there either.
        let held6 = std::net::TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, 0));
        let taken6 = held6
            .as_ref()
            .ok()
            .map(|l| l.local_addr().unwrap().port())
            .filter(|p| std::net::TcpStream::connect((std::net::Ipv6Addr::LOCALHOST, *p)).is_ok());
        let (failed, free) = (free_port(), free_port());
        assert!(!port_free(taken4));
        if let Some(p) = taken6 {
            assert!(!port_free(p));
        }
        let candidates = [Some(taken4), taken6, Some(failed), Some(free)].into_iter().flatten();
        assert_eq!(pick_from(candidates, &[failed]), free);
        // No candidate works: one the system picks, still not a failed one.
        let p = pick_from([taken4], &[]);
        assert!(p != taken4 && p != 0);
    }

    #[test]
    fn port_timeout_names_the_port_and_wait() {
        let e = anyhow::Error::from(PortTimeout(39229, Duration::from_secs(25)));
        assert!(e.to_string().contains("39229") && e.to_string().contains("25"));
        assert!(e.downcast_ref::<PortTimeout>().is_some());
    }

    const FAST: Patches = Patches { fast: true, full_names: false, quota: false, usage_banner: false, short_names: false, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const NAMES: Patches = Patches { fast: false, full_names: true, quota: false, usage_banner: false, short_names: false, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const QUOTA: Patches = Patches { fast: false, full_names: false, quota: true, usage_banner: false, short_names: false, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const BANNER: Patches = Patches { fast: false, full_names: false, quota: false, usage_banner: true, short_names: false, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const BOTH: Patches = Patches { fast: true, full_names: true, quota: false, usage_banner: false, short_names: false, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const ALL: Patches = Patches { fast: true, full_names: true, quota: true, usage_banner: false, short_names: false, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const SHORT: Patches = Patches { fast: false, full_names: false, quota: false, usage_banner: false, short_names: true, smooth_scroll: false, quick_start: false, local_plugins: false, version: None };
    const SMOOTH: Patches = Patches { fast: false, full_names: false, quota: false, usage_banner: false, short_names: false, smooth_scroll: true, quick_start: false, local_plugins: false, version: None };
    const GATE: &str = "let x=1;d=a&&!u&&c!=null&&c?.requirements?.featureRequirements?.fast_mode!==!1,f;";
    const STRIP: &str = "join(``);return t?r.replace(/^GPT-/iu,``):r}function Cpa(){";
    // Codex 26.917 app-primary bundle.
    const BLOCK: &str = "Cu(),LK=Hs(Ir,({get:e})=>{let t=e(Zx),n=e(iT).data;if(t.authMethod!==`chatgpt`||t.authLoading||t.accountLoading||t.authenticatedAccountId==null||t.accountId!==t.authenticatedAccountId||n?.account_id!==t.authenticatedAccountId||n.user_id!==t.userId||n.plan_type!==t.plan||n.rate_limit?.allowed!==!1||cOe(n)||F_({rateLimitStatus:n,isWorkspaceAccount:t.accountStructure===`workspace`})||e(hS,`local`))return!1;let r=gpe(n)";

    #[test]
    fn patches_gate_once() {
        let (out, missing) = patch_source(GATE, FAST);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert!(out.contains("d=!u&&c?.requirements?.featureRequirements?.fast_mode!==!1/*agentplus-fast*/"));
        assert_eq!(patch_source(&out, FAST), (None, vec![]));
    }

    #[test]
    fn patches_fast_access_since_26_1007() {
        // Codex 26.1007 app-initial bundle: the UI hook and the request.
        let hook = "r=e?.hostId??n,i=BYe(r),a=i?.authMethod===`chatgpt`||i?.authMethod===`personalAccessToken`,o=i?.authMethod??null,s;t[0]!==r||t[1]!==o?(s={authMethod:o,hostId:r},t[0]=r,t[1]=o,t[2]=s):s=t[2];";
        let request = "async function bga(e,t){let n=await _ga(e,t);if(n!==`chatgpt`&&n!==`personalAccessToken`)return null;let r=await KPe(e,t,{priority:`critical`});return e.query.setData(Hd,{authMethod:n,hostId:t},r),oee(r)}";
        let src = format!("{hook}{request}");
        let on = |v: &str| Patches { version: codex_version(v), ..FAST };
        for want in [on("26.1007.2314.0"), on("26.1013.4894.0"), FAST] {
            let (out, missing) = patch_source(&src, want);
            let out = out.unwrap();
            assert!(missing.is_empty());
            assert!(out.contains("i=BYe(r),a=!0/*agentplus-fast*/,o=i?.authMethod??null,s;"), "{out}");
            assert!(out.contains("let n=await _ga(e,t);if(!1)return null/*agentplus-fast*/;let r=await KPe("), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
        }
        // Both or nothing: one of them alone isn't enough.
        assert_eq!(patch_source(hook, on("26.1007.2314.0")), (None, vec!["Fast"]));
        assert_eq!(patch_source(request, on("26.1007.2314.0")), (None, vec!["Fast"]));
        // Each release gets only its own shape.
        assert_eq!(patch_source(GATE, on("26.1007.2314.0")), (None, vec!["Fast"]));
        assert_eq!(patch_source(&src, on("26.1001.1.0")), (None, vec!["Fast"]));
        assert!(patch_source(GATE, on("26.1001.1.0")).0.is_some());
        // A similar sign-in check elsewhere (app-primary) is left alone.
        let other = "k=(l===`local`||u?.authMethod===`chatgpt`||u?.authMethod===`personalAccessToken`)&&s!=null";
        assert_eq!(patch_source(other, FAST).0, None);
    }

    #[test]
    fn patches_fast_access_list_since_26_1016() {
        // Codex 26.1016 app-initial bundle: both checks also accept `amazonBedrock`.
        let hook = "r=e?.hostId??n,i=OT(r),a=i?.authMethod===`chatgpt`||i?.authMethod===`personalAccessToken`||i?.authMethod===`amazonBedrock`,o=i?.authMethod??null,s;t[0]!==r||t[1]!==o?(s={authMethod:o,hostId:r},t[0]=r,t[1]=o,t[2]=s):s=t[2];";
        let request = "async function t8s(e,t){let n=await Z6s(e,t);if(n!==`chatgpt`&&n!==`personalAccessToken`&&n!==`amazonBedrock`)return null;let r=await Hwn(e,t,{priority:`critical`});return e.query.setData(xC,{authMethod:n,hostId:t},r),fCe(r)}";
        let src = format!("{hook}{request}");
        let on = |v: &str| Patches { version: codex_version(v), ..FAST };
        for want in [on("26.1016.8622.0"), on("26.1021.2667.0"), FAST] {
            let (out, missing) = patch_source(&src, want);
            let out = out.unwrap();
            assert!(missing.is_empty());
            assert!(out.contains("i=OT(r),a=!0/*agentplus-fast*/,o=i?.authMethod??null,s;"), "{out}");
            assert!(out.contains("let n=await Z6s(e,t);if(!1)return null/*agentplus-fast*/;let r=await Hwn("), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
        }
        // Both or nothing.
        assert_eq!(patch_source(hook, on("26.1016.8622.0")), (None, vec!["Fast"]));
        assert_eq!(patch_source(request, on("26.1016.8622.0")), (None, vec!["Fast"]));
        // The 26.1007 shape doesn't take the longer list, and 26.1016 doesn't take the gate.
        assert_eq!(patch_source(&src, on("26.1007.2314.0")), (None, vec!["Fast"]));
        assert_eq!(patch_source(GATE, on("26.1016.8622.0")), (None, vec!["Fast"]));
    }

    #[test]
    fn patches_fast_in_chunks_since_26_1029() {
        // Codex 26.1029: the hook is copied into many chunks, the request is in another one.
        let hook = r#"h=(0,l.tn)(m),p=h?.authMethod==="chatgpt"||h?.authMethod==="personalAccessToken"||h?.authMethod==="amazonBedrock",g=h?.authMethod??null;u[0]!==m||u[1]!==g?(t={authMethod:g,hostId:m},u[0]=m):t=u[2];"#;
        let request = r#"async function p(e,t){let n=await (0,o.s)(e,t);if("chatgpt"!==n&&"personalAccessToken"!==n&&"amazonBedrock"!==n)return null;let i=await (0,l.Wr)(e,t,{priority:"critical"});return e.query.setData(l.b9,{authMethod:n,hostId:t},i),(0,r.W6)(i)}"#;
        let on = |v: &str| Patches { version: codex_version(v), ..FAST };
        for want in [on("26.1029.7803.0"), on("26.1211.0.0"), FAST] {
            let out = patch_source(hook, want).0.unwrap();
            assert!(out.contains("h=(0,l.tn)(m),p=!0/*agentplus-fast*/,g=h?.authMethod??null;"), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
            let out = patch_source(request, want).0.unwrap();
            assert!(out.contains(r#"let n=await (0,o.s)(e,t);if(!1)return null/*agentplus-fast*/;let i=await (0,l.Wr)("#), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
            let both = patch_source(&format!("{hook}{request}"), want).0.unwrap();
            assert_eq!(both.matches(FAST_MARK).count(), 2, "{both}");
        }
        // 26.1021 keeps the backtick shape.
        assert_eq!(patch_source(&format!("{hook}{request}"), on("26.1021.2667.0")), (None, vec!["Fast"]));
        // A similar sign-in check (no `authMethod??null` after it) is left alone.
        let other = r#"c=("local"===J||K?.authMethod==="chatgpt"||K?.authMethod==="personalAccessToken")&&null!=Z"#;
        assert_eq!(patch_source(other, on("26.1029.7803.0")).0, None);
    }

    #[test]
    fn patches_fast_helper_since_26_1212() {
        // Codex 26.1212: the hook's sign-in list is a helper; the request calls a module member.
        let hook = r#"u=n("Wuyk");function d(e){return"chatgpt"===e||"personalAccessToken"===e||"amazonBedrock"===e}n.d(t,{},{B:function(e){let t,n,c,f,m,g=(0,r.c)(19),p=l.y(o.D),h=e?.hostId??p,v=i.t(h),y=v?.authMethod;g[0]!==y?(t=d(y),g[0]=y,g[1]=t):t=g[1];"#;
        let request = r#"q:async function(e,t){let n=await i.s(e,t);if("chatgpt"!==n&&"personalAccessToken"!==n&&"amazonBedrock"!==n)return null;let a=await l.G(e,t,{priority:"critical"});return e.query.setData(l.b,{authMethod:n,hostId:t},a),r.W(a)}"#;
        let on = |v: &str| Patches { version: codex_version(v), ..FAST };
        for want in [on("26.1212.5555.0"), on("27.1.0.0"), FAST] {
            let out = patch_source(hook, want).0.unwrap();
            assert!(out.contains(r#"u=n("Wuyk");function d(){return!0/*agentplus-fast*/}n.d(t,{},{B:function(e){"#), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
            let out = patch_source(request, want).0.unwrap();
            assert!(out.contains(r#"let n=await i.s(e,t);if(!1)return null/*agentplus-fast*/;let a=await l.G(e,t,"#), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
        }
        // 26.1029 keeps its own shape.
        assert_eq!(patch_source(&format!("{hook}{request}"), on("26.1029.7803.0")), (None, vec!["Fast"]));
        // Another sign-in helper (not exported next to the hook) is left alone.
        let other = r#"function a(e){return"chatgpt"===e||"chatgptAuthTokens"===e}function s(e){return"free"===e}"#;
        assert_eq!(patch_source(other, on("26.1212.5555.0")).0, None);
    }

    #[test]
    fn patches_short_names_atom_since_26_1212() {
        let on = |v: &str| Patches { version: codex_version(v), ..SHORT };
        let gate = r#"function g(e){let o,t=(0,n.c)(3),d=i.L(l.W(a.J,"3849065407")),s=e.stripGptPrefix&&!d;nL=p.N(o.W(!!ta&&et.J,"3849065407")),x=i.L(l.W(a.J,"1234567890"))"#;
        for want in [on("26.1212.5555.0"), SHORT] {
            let out = patch_source(gate, want).0.unwrap();
            assert!(out.contains(r#"d=(i.L(l.W(a.J,"3849065407")),!1/*agentplus-short*/),s="#), "{out}");
            assert!(out.contains(r#"nL=(p.N(o.W(!!ta&&et.J,"3849065407")),!1/*agentplus-short*/),"#), "{out}");
            assert!(out.ends_with(r#"x=i.L(l.W(a.J,"1234567890"))"#), "{out}");
            assert_eq!(patch_source(&out, want), (None, vec![]));
        }
        // The older shape leaves the family lookup alone instead of turning the atom into false.
        assert_eq!(patch_source(gate, on("26.1029.7803.0")), (None, vec![Patches::names()[4]]));
    }

    #[test]
    fn patches_the_rest_in_chunks_since_26_1029() {
        let on = |p: Patches| Patches { version: codex_version("26.1029.7803.0"), ..p };
        // Names: the empty string is in double quotes; the ChatGPT model menu's own replace is left alone.
        let strip = r#"replace(/^GPT (?=\d)/u,"GPT-")).join("");return t?i.replace(/^GPT-/iu,""):i}n.d(t,{K:()=>r})"#;
        let out = patch_source(strip, on(NAMES)).0.unwrap();
        assert!(out.contains(r#".join("");return i/*agentplus-names*/}n.d("#), "{out}");
        assert_eq!(patch_source(r#"label:ts&&!tq?t.label.replace(/^GPT-/iu,""):t.label"#, on(NAMES)).0, None);
        // Quota: module-member atoms and a reversed comparison.
        let block = r#"let u=(0,o.un)(r.u,({get:e})=>{let t=e(a.PO),n=e(d.Ix).data;if("chatgpt"!==t.authMethod||t.authLoading||t.accountLoading||null==t.authenticatedAccountId||n.plan_type!==t.plan||n.rate_limit?.allowed!==!1||(0,i.Hw)(n))return!1;"#;
        let out = patch_source(block, on(QUOTA)).0.unwrap();
        assert!(out.starts_with(r#"let u=(0,o.un)(r.u,({get:e})=>{return!1/*agentplus-quota*/;let t=e(a.PO),"#), "{out}");
        assert_eq!(patch_source(&out, on(QUOTA)), (None, vec![]));
        // Short names: the hook is a module member.
        let gate = r#"l2=(0,p.A)(),l3=(0,s._U)(er.JW,"3849065407"),l5=(0,s.Ul)(j.B);let ej=(0,a._U)(v.JW,"3849065407"),x=(0,a._U)(v.JW,"1234567890")"#;
        let out = patch_source(gate, on(SHORT)).0.unwrap();
        assert_eq!(
            out,
            r#"l2=(0,p.A)(),l3=((0,s._U)(er.JW,"3849065407"),!1/*agentplus-short*/),l5=(0,s.Ul)(j.B);let ej=((0,a._U)(v.JW,"3849065407"),!1/*agentplus-short*/),x=(0,a._U)(v.JW,"1234567890")"#
        );
        assert_eq!(patch_source(&out, on(SHORT)), (None, vec![]));
    }

    #[test]
    fn hides_usage_banners_in_chunks_since_26_1029() {
        let on = |v: &str| Patches { version: codex_version(v), ..BANNER };
        let v = "26.1029.7803.0";
        // Codex 26.1029: the component, the server banner, the warning and the fallback notice,
        // each in some chunk.
        let comp = r#"R=null==b||S?x:B??x,H=R?.rate_limit_upsell?.banner_type==="image_generation_limit_reached",z=(0,r._U)(d.qM,j);if(!g)return k;f[11]!==k||f[12]!==x?(h=1):h=f[14];"#;
        let upsell = r#"d=(0,r.c)(29),{banner:_,fallbackContent:m,lastImpressionKeyRef:p,onDismiss:f,onShown:g,presentationKey:y,rateLimitStatus:b,renderContent:w,sendBlocked:v,requireEnabledNewChat:C,source:x,trackUsageLimitEvents:k,workCreditConversationId:A}=e,R=void 0!==v&&v,I=void 0!==C&&C,M=void 0===x?"rate_limit_upsell_banner":x,E=(0,i.useRef)(null);"#;
        let warning = "C=(0,a.c)(39),{rateLimit:S,warningThreshold:A}=e,I=(0,r.gh)(g.PR),{email:T}=(0,s.As)();";
        let fallback = "_=(0,a.c)(37),{banner:x,bannerKey:w,blockedModel:k,children:C,fallbackContent:S,hostId:A,rateLimitStatus:I,selectedModel:T}=e,j=(0,r.gh)(p.PR);";
        let out = patch_source(comp, on(v)).0.unwrap();
        assert!(out.contains("z=(0,r._U)(d.qM,j);if(!0)return k/*agentplus-banner*/;f[11]"), "{out}");
        let out = patch_source(upsell, on(v)).0.unwrap();
        assert!(
            out.contains(r#"workCreditConversationId:A}=e;if(x===void 0&&w==null)return null/*agentplus-banner*/;let R=void 0!==v&&v,I=void 0!==C&&C,M=void 0===x?"#),
            "{out}"
        );
        let out = patch_source(warning, on(v)).0.unwrap();
        assert!(out.contains("{rateLimit:S,warningThreshold:A}=e;return null/*agentplus-banner*/;let I=(0,r.gh)(g.PR),"), "{out}");
        let out = patch_source(fallback, on(v)).0.unwrap();
        assert!(out.contains("selectedModel:T}=e;return null/*agentplus-banner*/;let j=(0,r.gh)(p.PR);"), "{out}");
        let all = format!("{comp}{upsell}{warning}{fallback}");
        let out = patch_source(&all, on(v)).0.unwrap();
        assert_eq!(out.matches(BANNER_MARK).count(), 4, "{out}");
        assert_eq!(patch_source(&out, on(v)), (None, vec![]));
        // The JSX that draws the pieces isn't their props.
        let jsx = r#"(0,o.jsx)(l.r,{rateLimit:x,warningThreshold:E}),(0,o.jsx)(u.x,{banner:p,bannerKey:C,blockedModel:p.blocked_model_slug,fallbackContent:f})"#;
        assert_eq!(patch_source(jsx, on(v)).0, None);
        // A copy of the component without the early return is left alone.
        let copy = r#"z=K?.rate_limit_upsell?.banner_type==="image_generation_limit_reached",N=(0,l._U)(h.qM,V),H=K?.rate_limit_upsell;x[11]!==K?(v=1):v=x[17];"#;
        assert_eq!(patch_source(copy, on(v)).0, None);
        // 26.1021 needs all its pieces in one bundle and backticks.
        assert_eq!(patch_source(&all, on("26.1021.2667.0")).1.len(), 1);
    }

    #[test]
    fn chunks_of_the_chunked_layout() {
        assert_eq!(chunk_of("app://-/assets/782259.9dd29a0a62.js"), Some(true));
        assert_eq!(chunk_of("app://-/assets/async/24191.589dcc9878.js?v=1"), Some(false));
        // Not chunks: other files, workers and other scripts, the named layout's bundles.
        for url in [
            "app://-/assets/async/24191.589dcc9878.js.map",
            "app://-/assets/payment-success-celebration.e523af5278.json",
            "app://-/assets/async/24191.589dcc9878.css",
            "app://-/assets/workers/12.cadc9555.js",
            "app://-/assets/dotnet.js",
            "app://-/assets/dotnet.native.inc43q60w4.js",
            "app://-/assets/app-initial-ff48311587c5.js",
            "app://-/assets/detachedWindow-104b953a28b0.js",
            "app://-/index.html",
        ] {
            assert_eq!(chunk_of(url), None, "{url}");
        }
        let urls = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(Layout::of(&urls(&["app://-/assets/782259.9dd29a0a62.js", "app://-/assets/async/24191.589dcc9878.js"])), Some(Layout::Chunked));
        assert_eq!(Layout::of(&urls(&["app://-/assets/app-initial-ff48311587c5.js", "app://-/assets/index-90c6cda9bd3d.js"])), Some(Layout::Named));
        // 26.924's detached window has neither.
        assert_eq!(Layout::of(&urls(&["app://-/assets/detachedWindow-104b953a28b0.js", ""])), None);
        assert_eq!(Layout::of_version(Some([26, 1029])), Layout::Chunked);
        assert_eq!(Layout::of_version(Some([26, 1021])), Layout::Named);
        assert_eq!(Layout::of_version(None), Layout::Named);
        // Smooth scrolling only goes into entry chunks.
        assert!(for_chunk(SMOOTH, true).smooth_scroll && !for_chunk(SMOOTH, false).smooth_scroll);
        assert!(for_chunk(Patches { fast: true, ..SMOOTH }, false).fast);
    }

    #[test]
    fn keeps_gpt_prefix() {
        let (out, _) = patch_source(STRIP, NAMES);
        let out = out.unwrap();
        assert_eq!(out, "join(``);return r/*agentplus-names*/}function Cpa(){");
        assert_eq!(patch_source(&out, NAMES), (None, vec![]));
        // Not requested → untouched.
        assert_eq!(patch_source(STRIP, FAST), (None, vec!["Fast"]));
    }

    #[test]
    fn applies_what_it_finds() {
        let src = format!("{GATE}{STRIP}");
        let (out, missing) = patch_source(&src, BOTH);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert!(out.contains("/*agentplus-fast*/") && out.contains("/*agentplus-names*/"));
        let (out, missing) = patch_source(STRIP, BOTH);
        assert!(out.unwrap().contains("/*agentplus-names*/"));
        assert_eq!(missing, vec!["Fast"]);
    }

    #[test]
    fn drops_gpt_prefix_like_custom_providers() {
        // Codex 26.924 app-primary bundle: the gate is read in several components.
        let src = "c=o!==void 0&&o,l=Y(Zd,`3849065407`),u;if(r!=null){let e=c&&!l,n;I=Y(b?Zd:!1,`3849065407`),L=Y(zS,`local`)&&b;";
        let (out, missing) = patch_source(src, SHORT);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert_eq!(
            out,
            "c=o!==void 0&&o,l=(Y(Zd,`3849065407`),!1/*agentplus-short*/),u;if(r!=null){let e=c&&!l,n;I=(Y(b?Zd:!1,`3849065407`),!1/*agentplus-short*/),L=Y(zS,`local`)&&b;"
        );
        assert_eq!(patch_source(&out, SHORT), (None, vec![]));
        // Other gates are left alone.
        assert_eq!(patch_source("L=Y(zS,`local`),M=Y(Zd,`1234567890`)", SHORT).0, None);
    }

    #[test]
    fn appends_the_smooth_scrolling_style_once() {
        let src = "import{a}from\"./x.js\";a();\n//# sourceMappingURL=app-initial.js.map";
        let (out, missing) = patch_source(src, SMOOTH);
        let out = out.unwrap();
        assert!(missing.is_empty());
        // After the source map comment, on a line of its own.
        assert!(out.starts_with(src));
        let tail = &out[src.len()..];
        assert!(tail.starts_with("\n;(()=>{if(document.getElementById(`agentplus-smooth`))return;"));
        // Every pseudo-element (buttons up to 26.11, component classes since 26.1212).
        assert!(tail.contains("s.textContent=`*::before,*::after{will-change:auto!important}"));
        // Reduced motion: the old `animate-pulse` bar and the newer pulses.
        assert!(tail.contains(":root[data-reduced-motion=true] :is(.animate-pulse,[class*=LoadingBlock-],"));
        assert!(tail.contains("[class*=PulseIndicator-]::after{animation:none!important}`"));
        // Nothing that would end the template literal or interpolate.
        let css = tail.split("s.textContent=`").nth(1).unwrap().split('`').next().unwrap();
        assert!(!css.contains("${"));
        assert!(tail.ends_with("})();/*agentplus-smooth*/\n"));
        assert_eq!(patch_source(&out, SMOOTH), (None, vec![]));
        // Combined with a patch that isn't found, only that one is missing.
        let (out, missing) = patch_source(src, Patches { fast: true, ..SMOOTH });
        assert!(out.unwrap().contains(SMOOTH_MARK));
        assert_eq!(missing, vec!["Fast"]);
    }

    #[test]
    fn shortens_the_statsig_init_deadline() {
        let quick = Patches { quick_start: true, ..Patches::default() };
        // From the Statsig SDK chunk of 26.1215.
        let src = "get(e){let t=this._getInternalRequestArgs(\"GET\",e);return this._sendRequest(t,void 0,this._getInitializeDeadline(e.urlConfig.endpoint,e.skipInitTracking))}\
                   _getInitializeDeadline(e,t){if(e===s.Endpoint._initialize&&!0!==t&&null==this._netConfig.networkTimeoutMs)return Date.now()+3e4}_post(e,t,n){}";
        let (out, missing) = patch_source(src, quick);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert!(out.contains("null==this._netConfig.networkTimeoutMs)return Date.now()+3e3/*agentplus-quick*/}_post(e,t,n){}"));
        // The call site is left alone, and a second pass changes nothing.
        assert!(out.contains("this._getInitializeDeadline(e.urlConfig.endpoint,e.skipInitTracking))}"));
        assert_eq!(patch_source(&out, quick), (None, vec![]));
        // Another timeout of 30 s isn't touched.
        let other = "setTimeout(()=>r(3e4),o);return Date.now()+3e4}";
        assert_eq!(patch_source(other, quick).1, vec!["启动网络异常优化"]);
    }

    #[test]
    fn turns_off_the_curated_remote_plugins_gate() {
        let local = Patches { local_plugins: true, ..Patches::default() };
        // The three ways 26.1215 reads the gate: a hook, an atom, and a table of gate names.
        let src = "let O=v.J(a)&&w,R=C.Z(\"4218407052\"),P=p.t(e);\
                   let u=\"4218407052\",d=r.i(a.u,(e,{get:t})=>t(o.J,u));\
                   n={backgroundPaginated:\"2797990056\",curatedRemoteMarketplace:\"4218407052\"}";
        let (out, missing) = patch_source(src, local);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert!(!out.contains("\"4218407052\""));
        assert!(out.contains("R=C.Z(\"agentplus-off-4218407052\"/*agentplus-plugins*/),P=p.t(e)"));
        assert!(out.contains("let u=\"agentplus-off-4218407052\"/*agentplus-plugins*/,d="));
        assert!(out.contains("curatedRemoteMarketplace:\"agentplus-off-4218407052\"/*agentplus-plugins*/}"));
        // Other gates stay, and a second pass changes nothing.
        assert!(out.contains("backgroundPaginated:\"2797990056\""));
        assert_eq!(patch_source(&out, local), (None, vec![]));
        // Template-literal spelling too; a chunk without the gate reports it missing.
        let (out, _) = patch_source("R=C.Z(`4218407052`)", local);
        assert_eq!(out.unwrap(), "R=C.Z(\"agentplus-off-4218407052\"/*agentplus-plugins*/)");
        assert_eq!(patch_source("R=C.Z(\"1234\")", local).1, vec!["解锁登录功能"]);
    }

    #[test]
    fn unblocks_send_on_rate_limit() {
        let (out, missing) = patch_source(BLOCK, QUOTA);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert!(out.starts_with("Cu(),LK=Hs(Ir,({get:e})=>{return!1/*agentplus-quota*/;let t=e(Zx),n=e(iT).data;if(t.authMethod!==`chatgpt`"));
        assert_eq!(out.len(), BLOCK.len() + "return!1/*agentplus-quota*/;".len());
        assert_eq!(patch_source(&out, QUOTA), (None, vec![]));
        // A different atom without the rate-limit check is left alone.
        let other = "x=Hs(Ir,({get:e})=>{let t=e(Zx),n=e(iT).data;if(t.authMethod!==`chatgpt`||t.authLoading)return!1;";
        assert_eq!(patch_source(other, QUOTA), (None, vec![crate::i18n::l("Send after quota runs out", "额度用完仍可发送")]));
    }

    #[test]
    fn hides_usage_banners() {
        // Codex 26.917 app-primary bundle.
        let slot = "N=F($v,_);if(!n)return u;let P=pYe({hasImageGenerationLimit:i!=null,showModelLimit:f,showUpsell:g,showWorkspaceUsageLimit:h}),I=null;";
        let (out, missing) = patch_source(slot, BANNER);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert_eq!(out, "N=F($v,_);if(!0)return u/*agentplus-banner*/;let P=pYe({hasImageGenerationLimit:i!=null,showModelLimit:f,showUpsell:g,showWorkspaceUsageLimit:h}),I=null;");
        assert_eq!(patch_source(&out, BANNER), (None, vec![]));
        // Codex 26.924: the call is memoized by the React compiler.
        let slot = "N=Y(zS,_);if(!n)return u;let P=i!=null,F;t[11]!==f||t[12]!==g||t[13]!==h||t[14]!==P?(F=dCt({hasImageGenerationLimit:P,showModelLimit:f,showUpsell:g,showWorkspaceUsageLimit:h}),t[11]=f,t[12]=g,t[13]=h,t[14]=P,t[15]=F):F=t[15];";
        let (out, missing) = patch_source(slot, BANNER);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert_eq!(out, slot.replacen("if(!n)return u;", "if(!0)return u/*agentplus-banner*/;", 1));
        assert_eq!(patch_source(&out, BANNER), (None, vec![]));
        // Codex 26.928: one component holds the banner logic.
        let comp = "if(!n)return x;let E=T?.rate_limit_upsell?.banner_type===`image_generation_limit_reached`,D=J(Jy,f);if(!n)return c;let O;t[11]!==c||t[12]!==o?(O=1):O=t[14];";
        let (out, missing) = patch_source(comp, BANNER);
        let out = out.unwrap();
        assert!(missing.is_empty());
        assert_eq!(out, comp.replacen("D=J(Jy,f);if(!n)return c;", "D=J(Jy,f);if(!0)return c/*agentplus-banner*/;", 1));
        assert_eq!(patch_source(&out, BANNER), (None, vec![]));
        // With the version known, each release gets only the shape made for it.
        let on = |v: &str| Patches { version: codex_version(v), ..BANNER };
        let both = format!("x=`image_generation_limit_reached`,y=1;if(!a)return b;{slot}");
        let old = patch_source(&both, on("26.924.2738.0")).0.unwrap();
        assert!(old.starts_with("x=`image_generation_limit_reached`,y=1;if(!a)return b;"), "{old}");
        assert!(old.contains("if(!0)return u/*agentplus-banner*/;let P=i!=null"));
        for v in ["26.928.1915.0", "26.1001.1.0"] {
            let new = patch_source(&both, on(v)).0.unwrap();
            assert!(new.starts_with("x=`image_generation_limit_reached`,y=1;if(!0)return b/*agentplus-banner*/;"), "{v}: {new}");
            assert!(new.contains("if(!n)return u;let P=i!=null"), "{v}: the old slot is left alone");
        }
        assert_eq!(patch_source(slot, on("26.928.1915.0")).1.len(), 1, "26.928 doesn't fall back to the old shape");
        assert_eq!(patch_source(comp, on("26.924.2738.0")).1.len(), 1, "26.924 doesn't try the new shape");
        // Codex 26.1007: the thread composer's banners come from a lazily loaded chunk, whose
        // props are built in app-primary next to the component.
        let props = "usageBannerProps:{canShowUsageBanners:Kt&&Un==null,imageGenerationLimit:Gt,rateLimit:Jt}";
        let new = format!("{comp}{props}");
        let out = patch_source(&new, on("26.1007.2314.0")).0.unwrap();
        assert!(out.contains("D=J(Jy,f);if(!0)return c/*agentplus-banner*/;"), "{out}");
        assert!(out.contains("usageBannerProps:{canShowUsageBanners:!1/*agentplus-banner*/&&Kt&&Un==null,"), "{out}");
        assert_eq!(patch_source(&out, on("26.1007.2314.0")), (None, vec![]));
        // Both or nothing: either one alone leaves banners somewhere.
        assert_eq!(patch_source(comp, on("26.1007.2314.0")).1.len(), 1);
        assert_eq!(patch_source(props, on("26.1007.2314.0")).1.len(), 1);
        // Older releases keep their shape and leave the props alone.
        let old = patch_source(&new, on("26.1001.1.0")).0.unwrap();
        assert!(old.contains("if(!0)return c/*agentplus-banner*/;") && old.contains("canShowUsageBanners:Kt&&"), "{old}");
        // Codex 26.1013: the props are memoized into their own object; the destructuring and the
        // other JSX use of the component keep their key.
        let memo = "function X4e(e){let t=(0,DH.c)(26),{canShowUsageBanners:n,hostId:r}=e;}\
                    t[520]!==Qf?($f={canShowUsageBanners:Xf,workCreditConversationId:Zf,imageGenerationLimit:ln},t[512]=ln):$f=t[521];\
                    usageBannerProps:$f}),c=(0,SEt.jsx)(X4e,{canShowUsageBanners:!0,imageGenerationLimit:null})";
        let new = format!("{comp}{memo}");
        let out = patch_source(&new, on("26.1013.4894.0")).0.unwrap();
        assert!(out.contains("D=J(Jy,f);if(!0)return c/*agentplus-banner*/;"), "{out}");
        assert!(out.contains("($f={canShowUsageBanners:!1/*agentplus-banner*/&&Xf,workCreditConversationId:"), "{out}");
        assert!(out.contains("{canShowUsageBanners:n,hostId:r}=e") && out.contains("X4e,{canShowUsageBanners:!0,"), "{out}");
        assert_eq!(patch_source(&out, on("26.1013.4894.0")), (None, vec![]));
        assert_eq!(patch_source(memo, on("26.1013.4894.0")).1.len(), 1);
        // 26.1007 doesn't take the memoized shape, 26.1013 not the inline one.
        assert_eq!(patch_source(&new, on("26.1007.2314.0")).1.len(), 1);
        assert_eq!(patch_source(&format!("{comp}{props}"), on("26.1013.4894.0")).1.len(), 1);
        // Codex 26.1021: the props moved to lazily loaded chunks; the pieces the copy draws with
        // (server banner, running-low warning, model-fallback notice) render nothing.
        let upsell = "function RR(e){let t=(0,m0t.c)(27),{banner:n,fallbackContent:r,lastImpressionKeyRef:i,onDismiss:a,onShown:o,\
                      onOwnerRequestComplete:s,presentationKey:c,rateLimitStatus:l,renderContent:u,sendBlocked:d,source:f,\
                      trackUsageLimitEvents:p,workCreditConversationId:m}=e,h=d!==void 0&&d,g=f===void 0?`rate_limit_upsell_banner`:f,_=p===void 0||p;}";
        let warning = "function ZXt(e){let t=(0,QXt.c)(39),{rateLimit:n,warningThreshold:r}=e,i=Jd(B_),{email:a}=rw();}";
        let fallback = "function g0t(e){let t=(0,_0t.c)(37),{banner:n,bannerKey:r,blockedModel:i,children:a,fallbackContent:o,hostId:s,\
                        rateLimitStatus:c,selectedModel:l}=e,u=Jd(B_),d;}";
        let pieces = format!("{comp}{upsell}{warning}{fallback}");
        let out = patch_source(&pieces, on("26.1021.2667.0")).0.unwrap();
        assert!(out.contains("D=J(Jy,f);if(!0)return c/*agentplus-banner*/;"), "{out}");
        assert!(out.contains("workCreditConversationId:m}=e;if(f===void 0&&u==null)return null/*agentplus-banner*/;let h=d!==void 0&&d,g=f===void 0?"), "{out}");
        assert!(out.contains("{rateLimit:n,warningThreshold:r}=e;return null/*agentplus-banner*/;let i=Jd(B_),"), "{out}");
        assert!(out.contains("selectedModel:l}=e;return null/*agentplus-banner*/;let u=Jd(B_),d;"), "{out}");
        assert_eq!(patch_source(&out, on("26.1021.2667.0")), (None, vec![]));
        // All or nothing: any piece left draws its banners.
        for (i, part) in [comp, upsell, warning, fallback].into_iter().enumerate() {
            let partial = pieces.replacen(part, "", 1);
            assert_eq!(patch_source(&partial, on("26.1021.2667.0")), (None, vec![Patches::names()[3]]), "without part {i}");
        }
        // 26.1013 leaves the pieces alone (and misses its props); 26.1021 doesn't look for them.
        assert_eq!(patch_source(&pieces, on("26.1013.4894.0")).1.len(), 1);
        let out = patch_source(&format!("{pieces}{memo}"), on("26.1021.2667.0")).0.unwrap();
        assert!(out.contains("($f={canShowUsageBanners:Xf,"), "{out}");
        // A server banner with no source and no renderContent key isn't the one.
        let other = pieces.replacen("renderContent:u,", "", 1);
        assert_eq!(patch_source(&other, on("26.1021.2667.0")).0, None);
        // Version unknown: every shape, oldest first.
        let out = patch_source(&both, BANNER).0.unwrap();
        assert!(out.contains("if(!0)return u/*agentplus-banner*/;let P=i!=null"), "{out}");
        // An unrelated early return farther away (a block in between) is not taken.
        let far = "if(!a)return b;let c=()=>{x()};let P=dCt({hasImageGenerationLimit:P})";
        assert_eq!(patch_source(far, BANNER).0, None);
        // The helper that picks the banner kind has the same key but isn't touched.
        let helper = "function pYe({hasImageGenerationLimit:e,showModelLimit:t}){return t}";
        assert_eq!(patch_source(helper, BANNER).0, None);
    }

    #[test]
    fn codex_versions_pick_shapes() {
        assert_eq!(codex_version("26.928.1915.0"), Some([26, 928]));
        assert_eq!(codex_version(" 26.1001 "), Some([26, 1001]));
        assert_eq!(codex_version("26"), None);
        assert_eq!(codex_version("v26.928"), None);
        assert_eq!(Patches::default().for_codex(Some("26.924.2738.0")).version, Some([26, 924]));
        assert_eq!(Patches::default().for_codex(None).version, None);
        // Shapes since 0 / 26.924 / 26.928: the newest one not newer than the release.
        let shapes = [([0, 0], "a"), ([26, 924], "b"), ([26, 928], "c")];
        let picked = |v: Option<[u32; 2]>| {
            let seen = std::cell::RefCell::new(vec![]);
            by_version(v, &shapes, |s| {
                seen.borrow_mut().push(*s);
                None::<()>
            });
            seen.into_inner()
        };
        assert_eq!(picked(Some([26, 917])), ["a"]);
        assert_eq!(picked(Some([26, 924])), ["b"]);
        assert_eq!(picked(Some([26, 927])), ["b"]);
        assert_eq!(picked(Some([26, 928])), ["c"]);
        assert_eq!(picked(Some([27, 1])), ["c"]);
        assert_eq!(picked(None), ["a", "b", "c"]);
    }

    /// Checks a new Codex release: point `CODEX_ASSETS` at `webview/assets` of an extracted
    /// app.asar and run `cargo test real_bundles -- --ignored`. With Node on the PATH, every
    /// patched bundle must also still parse: a syntax error leaves Codex a blank window.
    #[test]
    #[ignore]
    fn real_bundles() {
        let dir = std::env::var("CODEX_ASSETS").expect("CODEX_ASSETS");
        let out = std::env::temp_dir().join(format!("agentplus-real-bundles-{}", std::process::id()));
        std::fs::create_dir_all(&out).unwrap();
        let node = std::process::Command::new("node").arg("--version").output().is_ok_and(|o| o.status.success());
        if !node {
            eprintln!("node not found: patched bundles aren't syntax-checked");
        }
        // Full and short names are exclusive: check each set on its own.
        // CODEX_VERSION (e.g. 26.928.1915.0) picks the shapes as a restart would; unset tries all of them.
        let version = std::env::var("CODEX_VERSION").ok().as_deref().and_then(codex_version);
        // The curated-remote gate the local plugin directory turns off came with 26.1212.
        let plugins_gate = version.is_none_or(|v| v >= [26, 1212]);
        let all = Patches { fast: true, full_names: true, quota: true, usage_banner: true, short_names: false, smooth_scroll: true, quick_start: true, local_plugins: plugins_gate, version };
        let short = Patches { short_names: true, version, ..Patches::default() };
        // The chunked layout (26.1029+) has its chunks in `async/` too, and every one is
        // patched, as on a restart.
        let async_dir = std::path::Path::new(&dir).join("async");
        let mut files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().path()).collect();
        if async_dir.is_dir() {
            files.extend(std::fs::read_dir(&async_dir).unwrap().map(|e| e.unwrap().path()));
        }
        // Which files each mark went into, to check a patch didn't land somewhere unexpected.
        let mut landed: Vec<(String, &str)> = vec![];
        for (set, want) in [all, short].into_iter().enumerate() {
            let mut missing = None;
            for path in &files {
                let url = path.to_string_lossy().replace('\\', "/");
                let here = match (bundle_of(&url), chunk_of(&url)) {
                    (Some(_), _) => want,
                    (None, Some(entry)) => for_chunk(want, entry),
                    (None, None) => continue,
                };
                {
                    let (patched, mut miss) = patch_source(&std::fs::read_to_string(path).unwrap(), here);
                    // As on a restart: smooth scrolling counts as not found in an async chunk.
                    if want.smooth_scroll && !here.smooth_scroll {
                        miss.push(Patches::names()[5]);
                    }
                    for mark in [FAST_MARK, NAMES_MARK, QUOTA_MARK, BANNER_MARK, SHORT_MARK, QUICK_MARK, PLUGINS_MARK] {
                        let n = patched.as_deref().map_or(0, |p| p.matches(mark).count());
                        if n > 0 {
                            landed.push((format!("{}: {n}", path.file_name().unwrap().to_string_lossy()), mark));
                        }
                    }
                    missing = Some(still_missing(missing, miss));
                    if let (true, Some(src)) = (node, patched) {
                        // .mjs: the bundles are ES modules.
                        let file = out.join(format!("{set}-{}.mjs", path.file_stem().unwrap().to_string_lossy()));
                        std::fs::write(&file, src).unwrap();
                        let check = std::process::Command::new("node").arg("--check").arg(&file).output().unwrap();
                        assert!(check.status.success(), "{} doesn't parse after patching:\n{}", file.display(), String::from_utf8_lossy(&check.stderr));
                    }
                }
            }
            assert_eq!(missing, Some(vec![]));
        }
        for (file, mark) in &landed {
            eprintln!("{mark} {file}");
        }
        let _ = std::fs::remove_dir_all(&out);
    }

    #[test]
    fn bundles_in_a_window() {
        let urls = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // Codex 26.924: the overlay, the main window and the detached window.
        let overlay = urls(&["app://-/assets/index-90c6cda9bd3d.js", "app://-/assets/app-shared-c568b0b98683.js", "app://-/assets/app-initial-ff48311587c5.js"]);
        assert_eq!(bundles_in(&overlay), ["app-initial-"]);
        let main = urls(&["app://-/assets/app-initial-ff48311587c5.js", "app://-/assets/app-primary-2a3f3664ac09.js", "app://-/assets/app-initial-ff48311587c5.js"]);
        assert_eq!(bundles_in(&main), ["app-initial-", "app-primary-"]);
        let detached = urls(&["app://-/assets/detachedWindow-104b953a28b0.js", "app://-/assets/app-shared-c568b0b98683.js", ""]);
        assert!(bundles_in(&detached).is_empty());
    }

    #[test]
    fn bundle_is_js_only() {
        assert_eq!(bundle_of("app://-/assets/app-primary-a7ff54c980af.js"), Some("app-primary-"));
        assert_eq!(bundle_of("app://-/assets/app-initial-fc9a33fdda88.js?v=1"), Some("app-initial-"));
        // The same-named stylesheet loads first; it must not count as the bundle.
        assert_eq!(bundle_of("app://-/assets/app-primary-484df789f2f5.css"), None);
        assert_eq!(bundle_of("app://-/assets/app-primary-a7ff54c980af.js.map"), None);
        assert_eq!(bundle_of("app://-/assets/wrap-app-primary-x.js"), None);
    }

    #[test]
    fn missing_only_when_no_bundle_has_it() {
        // app-initial has Fast and names, app-primary has the quota atom.
        let (_, a) = patch_source(&format!("{GATE}{STRIP}"), ALL);
        let (_, b) = patch_source(BLOCK, ALL);
        let m = still_missing(Some(still_missing(None, a)), b);
        assert!(m.is_empty());
        assert!(check_missing(ALL, m).unwrap().is_empty());
        let (_, a) = patch_source(STRIP, ALL);
        let m = still_missing(None, a);
        assert_eq!(m.len(), 2);
        assert_eq!(check_missing(ALL, m).unwrap().len(), 2);
        let (_, a) = patch_source("nothing here", QUOTA);
        assert!(check_missing(QUOTA, still_missing(None, a)).is_err());
    }
}
