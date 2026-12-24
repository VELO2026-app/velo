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
# --velo-text-muted rgba(76,101,137,.5), --space-5 24px,
# --text-base 18px, --text-sm 15px, --velo-content-width 336px,
# --velo-size-50 50px, --velo-shadow-glow, --radius-full). A change to
# variables.css will NOT reach this page and will not complain.
#
# The mandala ring is deliberately absent: it is a 65 KB raster living in the
# frontend bundle, and inlining it base64 would take this page from ~4 KB to
# ~90 KB -- against the instant-page reason the landing is server-rendered at
# all. The font is the same Google Fonts link the SPA uses, which depends on
# no host of ours.
#
# NO NAME AND NO MARK (BE-234, owner ruling 20.12, variant 1): every
# instance serves this page -- GooDo's invites too -- so it carries neither a
# brand's name nor its sign, and nothing stands in their place: the message
# is the page's first line and says what the page is. The stub's wordmark
# and its "VELΘ" title were here until then; an instance's own name and mark
# would need its brand package mounted into this backend (variant 2,
# rejected).
# =============================================================================
import html
from collections.abc import Sequence

from fastapi import status
from fastapi.responses import HTMLResponse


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
        # the service that holds the meeting: its "Войти" form is answered with
        # a 303 there, and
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
