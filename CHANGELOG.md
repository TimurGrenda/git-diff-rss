# Changelog

All notable changes to this project are documented here, following
[Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added
- Initial release: generate one Atom feed per configured GitHub repo, each entry
  containing the full inline unified diff of a commit (HTML-escaped in `<pre><code>`).
- Per-SHA disk cache so each commit diff is fetched exactly once, ever.
- Configurable `maxDiffBytes` truncation with a "see commit" notice.
- Graceful handling of per-repo failures and GitHub rate limits.
- README with systemd timer, nginx, and FreshRSS setup.
