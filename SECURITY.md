# Security policy

If you find a security issue in this project, please do **not** open a public issue.
Report it privately through GitHub: *Security → Report a vulnerability* on this repository.

What is in scope: the Flask application (`app.py`), its front end (`static/`, `templates/`) and the CI configuration.
The upstream services (Spotify, MusicBrainz) are out of scope.

A write-up of a past incident in this repository (leaked API credentials) and of the hardening that followed is in
[docs/security-case-study.md](docs/security-case-study.md).
