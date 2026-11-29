# =============================================================================
# VELO Backend -- the public page: the one HTML this backend serves (BE-267)
# =============================================================================
#
# Moved out of modules/practices/router.py (T-35) by BE-267, when a second
# route began to serve it: the /z/{code} pages of a practice and the
# /i/{startapp} page of an invite (core/app_links.py). Both are mounted at
# the root and server-rendered for the same reason -- OpenGraph: Telegram
# draws its card from the HTML it fetches, and an SPA returns an empty shell.
#
# The markup below is lifted from frontend/src/views/auth/TelegramStubView.vue
# (StandaloneStubView when it was lifted). TWO COPIES EXIST AND THAT IS
# ACCEPTED (owner ruling): this page changes about once a year, and
# polishing the landing belongs to the frontend team, who will reconcile
# them. Note what "lifted" really means, though -- the stub is not
# self-contained: its design tokens come from
# frontend/src/styles/variables.css and CANNOT be referenced from this host,
# so they are RESOLVED TO LITERALS here (--velo-primary #627a9c,
# --velo-text-primary #4c6589, --velo-text-secondary rgba(76,101,137,.7),
# --velo-text-muted rgba(76,101,137,.5), --space-5 24px, --text-2xl 50px,
# --text-base 18px, --text-sm 15px, --velo-content-width 336px,
# --velo-size-50 50px, --velo-shadow-glow, --radius-full). A change to
# variables.css will NOT reach this page and will not complain.
#
# The mandala ring is deliberately absent: it is a 65 KB raster living in the
# frontend bundle, and inlining it base64 would take this page from ~4 KB to
# ~90 KB -- against the instant-page reason the landing is server-rendered at
# all. The vector wordmark is inlined instead (frontend/public/icons/
# velo-word-blue.svg, viewBox cropped to the path's own bounding box). The
# font is the same Google Fonts link the SPA uses, which depends on no host
# of ours.
# =============================================================================
import html
from collections.abc import Sequence

from fastapi import status
from fastapi.responses import HTMLResponse

# frontend/public/icons/velo-word-blue.svg -- one path, inlined verbatim.
_VELO_WORDMARK_PATH = (
    "m160.12 238.04c0.402-1.206 0.854-1.943 1.357-2.211 0.535-0.301 1.038-0.4"
    "52 1.507-0.452s0.837 0.134 1.105 0.402c0.301 0.268 0.452 0.586 0.452 0.9"
    "54 0 0.402-0.084 0.821-0.251 1.256l-10.952 30.997c-0.268 0.771-0.687 1.3"
    "07-1.256 1.608-0.569 0.268-1.206 0.402-1.909 0.402-0.603 0-1.206-0.134-1"
    ".809-0.402-0.569-0.268-0.971-0.737-1.205-1.407l-10.802-30.846c-0.134-0.3"
    "68-0.201-0.737-0.201-1.105 0-0.503 0.168-0.938 0.503-1.306 0.335-0.369 0"
    ".887-0.553 1.658-0.553 0.469 0 1.055 0.151 1.758 0.452 0.737 0.268 1.306"
    " 1.005 1.708 2.211l8.943 27.279h0.301l9.093-27.279zm29.938 6.078c-0.938 "
    "0-1.658-0.234-2.16-0.703-0.502-0.502-0.754-1.356-0.754-2.562v-2.813h-11."
    "906v13.162h10.55c0.469 0 0.821 0.151 1.055 0.452 0.234 0.268 0.352 0.586"
    " 0.352 0.955 0 0.335-0.151 0.653-0.452 0.954-0.268 0.268-0.587 0.402-0.9"
    "55 0.402h-10.55v14.368h12.66v-2.813c0-1.206 0.251-2.043 0.754-2.512 0.50"
    "2-0.502 1.222-0.753 2.16-0.753 1.44 0 2.16 0.837 2.16 2.511v4.371c0 0.73"
    "7-0.268 1.239-0.804 1.507-0.502 0.235-1.239 0.352-2.21 0.352h-17.835c-1."
    "54 0-2.311-0.837-2.311-2.512v-30.595c0-1.675 0.771-2.512 2.311-2.512h17."
    "081c0.971 0 1.708 0.117 2.211 0.352 0.536 0.234 0.804 0.736 0.804 1.507v"
    "4.371c0 1.674-0.721 2.511-2.161 2.511zm30.675 17.483c1.44 0 2.16 0.838 2"
    ".16 2.512v5.275c0 0.603-0.268 1.022-0.803 1.256-0.503 0.235-1.24 0.352-2"
    ".211 0.352h-16.579c-1.54 0-2.311-0.837-2.311-2.512v-30.595c0-0.938 0.168"
    "-1.591 0.503-1.959 0.368-0.369 0.938-0.553 1.708-0.553 2.143 0 3.215 1.2"
    "89 3.215 3.868v29.088h11.404v-3.466c0-1.206 0.251-2.043 0.754-2.512 0.50"
    "2-0.502 1.222-0.754 2.16-0.754zm41.11-8.59c0 3.717-0.637 6.966-1.909 9.7"
    "46-1.24 2.746-3.082 4.89-5.527 6.43-2.445 1.541-5.476 2.311-9.093 2.311-"
    "3.717 0-6.815-0.77-9.294-2.311-2.445-1.54-4.27-3.7-5.476-6.48s-1.808-6.0"
    "29-1.808-9.747c0-3.684 0.602-6.899 1.808-9.645 1.206-2.747 3.031-4.89 5."
    "476-6.431 2.479-1.541 5.593-2.311 9.344-2.311 3.584 0 6.598 0.77 9.043 2"
    ".311 2.445 1.507 4.287 3.651 5.527 6.431 1.272 2.746 1.909 5.978 1.909 9"
    ".696zm-28.335 0c0 4.521 0.955 8.088 2.864 10.7 1.909 2.579 4.89 3.869 8."
    "942 3.869 4.086 0 7.067-1.29 8.943-3.869 1.875-2.612 2.813-6.179 2.813-1"
    "0.7 0-4.522-0.938-8.055-2.813-10.601-1.876-2.579-4.84-3.868-8.893-3.868-"
    "4.052 0-7.05 1.289-8.992 3.868-1.909 2.546-2.864 6.079-2.864 10.601zm4.2"
    "2 1.708v-3.919h15.172v3.919h-15.172z"
)


def public_page(
    *,
    title: str,
    message: str,
    status_code: int,
    og_title: str | None = None,
    og_description: str | None = None,
    buttons: Sequence[tuple[str, str]] = (),
    hint: str | None = None,
    form_html: str = "",
    form_action: str = "'none'",
    no_store: bool = False,
) -> HTMLResponse:
    """The ONE public page this backend serves, in every state it has: the
    /z/{code} pages (practices/router.py) and the /i/{startapp} invite page
    (core/app_links.py).

    buttons are (href, label) pairs in order: the first is drawn as the
    primary button, every other one as secondary.

    form_html is markup the caller has ALREADY escaped (_guest_name_form is
    the only caller); it lands between the message and the buttons.
    form_action is the CSP source list for form submissions: 'none' for
    every page but the guest name page, which is the only one with forms.
    no_store marks a page that is not safe to serve twice -- the guest name
    page claims a name per view, and a cache replaying one view to two
    people would hand both of them the same name.

    og tags are emitted only when a caller passes them: a code naming nothing
    has nothing to describe, and inventing a description there would be a
    preview card for a practice that does not exist.

    Every interpolated value goes through html.escape -- a practice title is
    master-supplied text, and this is the first place in this system where
    such text is rendered as HTML rather than handed to a JSON client.
    """
    og = ""
    if og_title is not None:
        og = (
            f'<meta property="og:type" content="website">'
            f'<meta property="og:title" content="{html.escape(og_title)}">'
            f'<meta property="og:description" '
            f'content="{html.escape(og_description or "")}">'
        )
    buttons_html = "".join(
        f'<a class="btn btn--{"primary" if i == 0 else "secondary"}" '
        f'href="{html.escape(href)}" rel="noopener">{html.escape(label)}</a>'
        for i, (href, label) in enumerate(buttons)
    )
    hint_html = (
        f'<p class="hint">{html.escape(hint)}</p>' if hint else ""
    )
    return HTMLResponse(
        status_code=status_code,
        content=(
            "<!doctype html><html lang='ru'><head><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            f"<title>{html.escape(title)}</title>"
            f"{og}"
            "<link rel='preconnect' href='https://fonts.googleapis.com'>"
            "<link rel='preconnect' href='https://fonts.gstatic.com' crossorigin>"
            "<link rel='stylesheet' href='https://fonts.googleapis.com/css2"
            "?family=Marmelad&display=swap'>"
            "<style>"
            "*{box-sizing:border-box}"
            "body{margin:0;min-height:100vh;display:flex;flex-direction:column;"
            "align-items:center;justify-content:center;padding:24px;"
            "background:#ffffff;color:#4c6589;text-align:center;"
            "font-family:'Marmelad','Noto Sans',sans-serif}"
            ".mark{width:180px;margin-bottom:8px}"
            ".title{font-size:50px;font-weight:400;letter-spacing:.02em;"
            "margin:0 0 16px}"
            # pre-line, not the default: callers pass "\n" between the
            # practice title and its time (see the landing endpoint), and
            # without this HTML collapses that newline into a space --
            # title and time ran together on one line.
            ".msg{font-size:18px;color:rgba(76,101,137,.7);margin:0 0 33px;"
            "max-width:320px;line-height:1.5;white-space:pre-line}"
            ".btn{display:inline-flex;align-items:center;justify-content:center;"
            "width:100%;max-width:336px;height:50px;font-size:18px;"
            "text-decoration:none;border-radius:9999px;"
            "border:1px solid #ffffff;box-shadow:0 0 20.9px 7px #ffffff;"
            "margin-bottom:12px}"
            ".btn--primary{background:#627a9c;color:#ffffff}"
            ".btn--secondary{background:#ffffff;color:#4c6589;"
            "border:1px solid rgba(76,101,137,.25);box-shadow:none}"
            ".hint{font-size:15px;color:rgba(76,101,137,.5);margin:16px 0 0;"
            "max-width:280px;line-height:1.4}"
            "form{width:100%;max-width:336px;margin:0 0 12px}"
            "button.btn{font-family:inherit;cursor:pointer}"
            ".guest-name{font-size:22px;margin:0 0 16px}"
            ".field{display:block;width:100%;height:50px;padding:0 20px;"
            "margin:0 0 8px;font-family:inherit;font-size:18px;color:#4c6589;"
            "border:1px solid rgba(76,101,137,.25);border-radius:9999px}"
            ".field-note{font-size:14px;color:rgba(76,101,137,.5);"
            "margin:0 0 16px;line-height:1.4}"
            "</style></head><body>"
            "<svg class='mark' viewBox='134 232 130 42' fill='#4c6589' "
            "xmlns='http://www.w3.org/2000/svg' aria-hidden='true'>"
            f"<path d='{_VELO_WORDMARK_PATH}'/></svg>"
            "<h1 class='title'>VEL\u0398</h1>"
            f"<p class='msg'>{html.escape(message)}</p>"
            f"{form_html}{buttons_html}{hint_html}"
            "</body></html>"
        ),
        # A narrow CSP for the ONLY HTML this backend serves. Everything the
        # page needs is enumerated, and nothing else is allowed: no scripts
        # at all (there are none), styles inline plus Google Fonts, fonts
        # from gstatic. `base-uri 'none'` costs nothing and removes a class
        # of injection outright. `form-action` is 'none' on every page but
        # the guest name page (GT-21 step B), which opens it to itself and to
        # Zoom: its "Войти" form is answered with a 303 to zoom.us, and
        # form-action may be enforced on that redirect too. script-src stays
        # closed there as well -- the page works on plain forms.
        #
        # Scoped to this response rather than set in nginx on purpose: the
        # SPA needs a different policy, and one policy loose enough for both
        # protects neither.
        headers={
            "Content-Security-Policy": (
                "default-src 'none'; "
                "style-src 'unsafe-inline' https://fonts.googleapis.com; "
                "font-src https://fonts.gstatic.com; "
                "img-src 'self' data:; "
                f"form-action {form_action}; base-uri 'none'"
            ),
            "X-Content-Type-Options": "nosniff",
            **({"Cache-Control": "no-store"} if no_store else {}),
        },
    )


def not_a_link_page(message: str) -> HTMLResponse:
    """404 for an address that names nothing. NO og tags -- there is nothing
    truthful to describe, and a preview card must not paint something that
    does not exist (or must not be told apart from garbage: an existence
    oracle). `message` is the page's own words for what may have happened.
    """
    return public_page(
        title="Ссылка не найдена",
        message=message,
        status_code=status.HTTP_404_NOT_FOUND,
    )
