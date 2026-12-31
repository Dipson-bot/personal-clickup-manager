# Publish a new version as a GitHub Release.
#   1. bump "version" in manifest.json, update CHANGELOG.md, commit + push
#   2. run:  ./release.ps1
# Builds dist/personal-clickup-manager-v<version>.zip (extension files only),
# tags v<version> and creates the GitHub Release with the zip attached.
# Needs: git, node (syntax check), GitHub CLI signed in (gh auth login).
#   ./release.ps1 -Prerelease  = a GitHub pre-release (for testers picked in
#   update-policy.json "preview"); installed copies ignore it otherwise.
param([switch]$Prerelease)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$tag = "v$version"
Write-Host "Releasing $tag"

# Refuse to release uncommitted work or an existing tag.
if (git status --porcelain) { throw "Uncommitted changes - commit (and push) first." }
if (git tag --list $tag) { throw "Tag $tag already exists - bump the version in manifest.json." }

# Any git or gh step that fails must stop the script. Without this the tag and
# the Release were still created after `git push` was REJECTED, so the script
# printed "Published" while the code had never reached the branch - a release
# that exists but that nobody is told about, and that cannot be rebuilt.
function Invoke-Step([string]$exe, [string[]]$stepArgs, [string]$what) {
  & $exe @stepArgs
  if ($LASTEXITCODE -ne 0) { throw "$exe $($stepArgs -join ' ') failed ($what) - stopped before the next step." }
}

# The remote being ahead is the case that bites: another machine, or another
# session working the same folder, can commit and push while this copy is stale.
# `git push` is then rejected outright. Catch it BEFORE building anything, so
# the fix is a pull and a re-run rather than a half-published release.
$branch = (git rev-parse --abbrev-ref HEAD)
Invoke-Step "git" @("fetch", "origin", "--quiet") "cannot reach GitHub"
$behind = [int](git rev-list --count "HEAD..origin/$branch")
if ($behind -gt 0) { throw "origin/$branch is $behind commit(s) ahead of this copy - pull or rebase first, then re-run." }
$ahead = [int](git rev-list --count "origin/$branch..HEAD")
if ($ahead -gt 0) { Write-Host "$ahead commit(s) to push" }

# Syntax check every script that ships.
$js = @("background.js", "lib-pcplan.js", "popup.js", "report-frame.js", "file-find.js", "frame-esc.js", "options.js", "phone-timer.js", "offscreen.js", "update.js", "auto-update.js", "wrapup.js", "notify-menu.js", "export-tasks.js", "lib-zip.js", "lib-unzip.js", "lib-automation.js", "lib-availability.js", "lib-clickup.js", "lib-crypto.js", "week-plan.js", "lib-tidy.js", "lib-drive.js", "lib-fair.js", "history.js", "lib-render.js", "render-check.js", "lib-audit.js", "site-audit.js", "lib-syncall.js", "lib-drivemove.js", "lib-descfmt.js", "desc-check.js", "plain-timer.js", "builtin-tracking.js", "task-panel.js", "lib-updater.js", "offscreen-updater.js", "celebrate.js", "celebrate-window.js", "fx.js", "pcm-help.js", "tracker.js", "bulk-edit.js", "pcm-search.js", "task-sort.js", "breakdown.js", "lib-days.js", "calendar.js", "notices.js", "insights-plus.js", "dash-style.js", "header-ui.js", "weather.js", "paused-clients.js", "plan-apply.js", "task-notes.js", "task-dupes.js", "rollup-help.js", "md-notes.js", "mention.js", "long-list.js", "local-tasks.js", "ui-extras.js", "automation.js", "lib-rules.js", "nav-badges.js", "simple-view.js", "assignees.js", "add-time.js", "lib-taskfiles.js", "task-files.js", "reminders.js", "hub.js", "find-many.js", "week-fold.js", "ar-status.js", "client-notices.js", "undo.js", "ui-theme.js", "studio.js", "guide-demo.js", "guide-videos.js", "slack-ui.js", "slack-card.js", "lib-teamdocs.js", "chart-explain.js", "site-detail.js", "lib-gdata.js", "report-export.js", "whats-next.js", "wn-next.js", "wn-sync.js", "teams.js", "lib-techcheck.js", "ranky-art.js", "ranky-cmd.js", "ranky-desk-ask.js", "listen.js", "wake.js", "lib-ai.js", "pet.js", "home-cards.js", "home.js", "lib-slackwatch.js", "lib-meetings.js", "esc-back.js", "reports.js", "viewer.js")
foreach ($f in $js) { node --check $f; if ($LASTEXITCODE -ne 0) { throw "Syntax error in $f" } }

# Package only what the extension needs.
$files = @("manifest.json", "background.js", "popup.html", "popup.js", "options.html", "options.js", "phone-timer.js", "offscreen.html", "offscreen.js", "listen.html", "report-frame.html", "report-frame.js", "file-find.js", "frame-esc.js", "update.html", "update.js", "auto-update.html", "auto-update.js", "wrapup.html", "home.html", "wrapup.js", "notify-menu.js", "export-tasks.js", "lib-zip.js", "lib-unzip.js",
  "lib-automation.js", "lib-availability.js", "lib-clickup.js", "lib-crypto.js", "week-plan.js", "lib-tidy.js", "lib-drive.js", "lib-fair.js", "history.js", "lib-render.js", "render-check.js", "lib-audit.js", "site-audit.js", "ranky-art.js", "lib-pcplan.js", "ranky-cmd.js", "ranky-desk-ask.js", "listen.js", "wake.js", "lib-ai.js", "pet.js", "home-cards.js", "home.js", "lib-slackwatch.js", "lib-meetings.js", "esc-back.js", "reports.js", "viewer.js", "client-filters.js", "lib-teamdocs.js", "chart-explain.js", "lib-syncall.js", "lib-drivemove.js", "lib-descfmt.js", "desc-check.js", "plain-timer.js", "builtin-tracking.js", "task-panel.js", "lib-updater.js", "offscreen-updater.js", "celebrate.js", "celebrate-window.js", "celebrate.html", "slack-card.html", "fx.js", "pcm-help.js", "tracker.html", "tracker.js", "bulk-edit.js", "pcm-search.js", "task-sort.js", "breakdown.js", "lib-days.js", "calendar.js", "notices.js", "insights-plus.js", "dash-style.js", "header-ui.js", "weather.js", "paused-clients.js", "plan-apply.js", "task-notes.js", "task-dupes.js", "rollup-help.js", "md-notes.js", "mention.js", "long-list.js", "local-tasks.js", "ui-extras.js", "automation.js", "lib-rules.js", "nav-badges.js", "simple-view.js", "assignees.js", "add-time.js", "lib-taskfiles.js", "task-files.js", "reminders.js", "hub.js", "find-many.js", "week-fold.js", "ar-status.js", "client-notices.js", "undo.js", "ui-theme.js", "studio.js", "guide-demo.js", "guide-videos.js", "slack-ui.js", "slack-card.js", "site-detail.js", "lib-gdata.js", "report-export.js", "whats-next.js", "wn-next.js", "wn-sync.js", "teams.js", "lib-techcheck.js", "theme-studio.css", "share.html", "team-hub.gs", "vendor", "icons", "sounds", "README.md", "CHANGELOG.md")
New-Item -ItemType Directory -Force dist | Out-Null
$zip = "dist/personal-clickup-manager-$tag.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $files -DestinationPath $zip
Write-Host "Built $zip"

# Release notes = only this version's section of CHANGELOG.md ("## v<version>" up to the next "## ").
$notes = "dist/notes-$tag.md"
$lines = Get-Content CHANGELOG.md
$start = ($lines | Select-String -Pattern ("^## " + [regex]::Escape($tag) + "(\s|$)") | Select-Object -First 1).LineNumber
if (-not $start) { throw "CHANGELOG.md has no ## $tag section - add one first." }
$section = @(); for ($i = $start; $i -lt $lines.Count; $i++) { if ($lines[$i] -match "^## ") { break }; $section += $lines[$i] }
# The zip's SHA-256 at the bottom, so anyone can check a download is exactly
# what was published (Windows Defender sometimes guesses at a new unsigned zip).
$sha = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
$section += ""
$section += ("SHA-256 of " + (Split-Path $zip -Leaf) + ": " + $sha)
$section -join "`n" | Set-Content -Encoding utf8 $notes
Invoke-Step "git" @("push") "the branch is not on GitHub"
Invoke-Step "git" @("tag", $tag) "could not tag"
Invoke-Step "git" @("push", "origin", $tag) "the tag is not on GitHub"
$relArgs = @("release", "create", $tag, $zip, "--title", "$tag", "--notes-file", $notes)
if ($Prerelease) { $relArgs += "--prerelease" }
Invoke-Step "gh" $relArgs "the Release page was not created"
Write-Host "Published $tag - installed copies will see it within ~12 hours."
