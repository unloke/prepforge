"""Legal pages (Phase 6 launch requirement): Terms of Service + Privacy Policy.

These ship as **honest placeholders** — real terms must be reviewed by counsel before
public launch. The privacy text names every service the code talks to and what it keeps:
change it with the code. The copy is clearly marked as a template, not legal advice. Served as plain documents (not under the SPA's cross-origin-isolation headers).
"""
from __future__ import annotations

import os

from fastapi import APIRouter
from fastapi.responses import HTMLResponse

router = APIRouter(tags=["legal"])

_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} — PrepForge Chess</title>
<style>body{{font:16px/1.6 system-ui,sans-serif;max-width:46rem;margin:3rem auto;padding:0 1rem;color:#222}}
.notice{{background:#fff7e6;border:1px solid #f0c36d;padding:.75rem 1rem;border-radius:6px}}
a{{color:#1a5fb4}}</style></head>
<body>
<p><a href="/">&larr; PrepForge Chess</a></p>
<h1>{title}</h1>
{body}
<p><a href="/terms">Terms of Service</a> · <a href="/privacy">Privacy Policy</a> ·
<a href="/source">Source and licences</a></p>
</body></html>
"""

_TEMPLATE_NOTICE = """
<p class="notice"><strong>Template — not yet legal advice.</strong> This is placeholder
text. Replace it with a version reviewed by counsel.</p>
"""

REPOSITORY = "https://github.com/unloke/prepforge"

# What the AGPL asks a hosted copy to offer its users: the source it runs.
_SOURCE = """
<p>PrepForge Chess is free software under the
<a href="{repository}/blob/{version}/LICENSE">AGPL-3.0-or-later</a>.</p>
<ul>
<li><a href="{repository}/tree/{version}">Source code of this version</a></li>
<li><a href="/static/third-party-notices.txt">Third-party notices</a></li>
</ul>
"""

_TERMS = """
<p>By using PrepForge Chess you agree to use the service lawfully and not to abuse,
disrupt, or attempt to gain unauthorized access to other users' data.</p>
<p>The software is open source under AGPL-3.0-or-later; the hosted service is provided
"as is", without warranty.</p>
"""

_PRIVACY = """
<p>We store the data you create (account email, repertoires, analyses, training
progress, messages) to provide the service. Passwords are stored hashed; linked
third-party tokens (e.g. Lichess) are encrypted at rest.</p>
<p>Signing in with Google gives us your Google account's email address and name. Your
browser asks Lichess directly for games, and for opening statistics with your linked
account's token. The Maia model is downloaded from Hugging Face. These services see
your IP address when your browser contacts them.</p>
<p>When the app fails, it sends us an error report with your IP address, browser and
account id.</p>
<p>People and teams you share a repertoire with see it, your name and the messages you
write on it.</p>
<p>You may export or delete your account data at any time from Settings. Messages you
wrote on other people's repertoires stay, without your name. Backups keep deleted data
for up to a year. Work done without an account is deleted 30 days after your last
visit. We do not sell personal data.</p>
"""


@router.get("/terms", response_class=HTMLResponse, include_in_schema=False)
def terms() -> HTMLResponse:
    return HTMLResponse(_PAGE.format(title="Terms of Service", body=_TEMPLATE_NOTICE + _TERMS))


@router.get("/privacy", response_class=HTMLResponse, include_in_schema=False)
def privacy() -> HTMLResponse:
    return HTMLResponse(_PAGE.format(title="Privacy Policy", body=_TEMPLATE_NOTICE + _PRIVACY))


@router.get("/source", response_class=HTMLResponse, include_in_schema=False)
def source() -> HTMLResponse:
    # Render sets RENDER_GIT_COMMIT on every deploy.
    version = os.getenv("RENDER_GIT_COMMIT", "main")
    return HTMLResponse(_PAGE.format(
        title="Source and licences", body=_SOURCE.format(repository=REPOSITORY, version=version)))
