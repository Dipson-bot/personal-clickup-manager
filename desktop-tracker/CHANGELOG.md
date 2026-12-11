# ClickUp Tracker changelog

## 0.5.5
- Click Ranky to chat with it (answers come from the extension in Chrome); the chat opens in its own little window beside Ranky so Ranky never moves or flickers, fades in and out smoothly, closes when you click anywhere else, and shows the task you're tracking with its live time at the top. It waves every so often, does tricks on double-click and after a drag, and right-click › Play picks one. Show Ranky on the desktop is also in the tracker's right-click menu.
- Show Ranky on the desktop in the tray menu, and Hide Ranky in its right-click menu: both stay in step with the extension, as does its look.
- Ranky stays above the taskbar (it can't be dragged under it), its right-click menu has Look to pick its costume, and it plays a different animation for reminders, Slack messages, meetings, a task going over its estimate and a running task.
- Ranky on the desktop: with General › Show Ranky on the desktop ticked in the extension, Ranky floats on the screen, always on top. Drag it anywhere (it remembers the place), click it for today's tracked time, right-click to open the dashboard, reset its place or hide it.

## 0.5.4
- Drag the strip on the taskbar directly to move it (press and move); a plain click still opens the small card.
- New task writes the description in the team's format (Pre Description, Pre File, Description, File), the same as the extension: what you type goes into Pre Description and links on the last line into File, so it fits What's Next and Insights › Descriptions.

## 0.5.3
- Opens Site monitor's hosting links in the Chrome profile you pick (the one with the hosting logins saved).
- 👥 Meeting is also there when no timer is running (in the small card and the full view), so a meeting can be tracked straight away on the daily Extra Task.

## 0.5.2
- The small card opens when you press on the strip (not when you point at it; every press counts) and closes when the pointer leaves; the strip's ■ and ✓ work as before.
- Double-click the tracked time or the estimate in the card's Overall line now works on Windows (the window's drag area was swallowing the clicks).
- Editing a description: its links stay clickable, listed under the box.
- Hover card (smaller view): 📅 Start and 📅 Due buttons open the app's own small calendar to change the task's dates; 👥 Meeting stops this timer and tracks a meeting on the daily Extra Task. Today, Stop and Done left the card (the strip's ■ and ✓ do that).
- The strip's ✓ now does all of Done: stops the timer, sets the due date to today and completes the task.
- Overall 42m / 1h: double-click the tracked time to add time you worked but didn't track (e.g. 30m), or the estimate to change it (e.g. 1h 30m); Enter saves, Esc cancels.
- Bigger view: a Details panel (shown; Hide folds it) to edit the task straight from the tracker - name, status, priority, start and due dates, estimate, add time, description - with the people and tags. The description reads like normal text (links you can click, no Markdown brackets); ✎ Edit to change it, saved only when you change it. The note and the comments sit under it in Note & comments (hidden until Show).
- The hover card's buttons fit on one row: 📅 Start, 📅 Due, Extra, 👥 Meeting and ▾ (the dates are in the Start / Due tooltips; the due date is on the line above).
- ＋ New task (▾ menu, the bigger view, or when no timer runs): name, client (the same clients as the dashboard's New task - also folders shared with you and the folders of your own tasks; searchable by name or folder), priority, start and due dates, estimate, description (starts in the team's format: Client Description, Pre Description, Pre File, Description, File), assign to me, start its timer now - created in ClickUp like the dashboard's New task.
- Bigger view: a cleaner Details panel; double-click the description to edit it. Status and Priority are the app's own lists (they no longer close by themselves).

## 0.5.1
- Several helper Chrome profiles at once, each with its own Google account: report screenshots go to the right one, and WordPress reads only to the profile signed in to WordPress.
- Now for Linux too (Fedora, Mint, Ubuntu and others): an AppImage that runs anywhere, plus a .deb and an .rpm. On Linux the timer is a small floating strip, and Start with the computer works there as well.

## 0.5.0
- Your timer runs on your own time on a task: a task handed to you (a review after the developer) starts at 0 for you, not at the time someone else already tracked on it.
- Menu fixes.

## 0.4.9
- Read from WordPress through this app (for your other Chrome profile) now brings back each site's WordPress version too, not only the PHP version.
- Menu fixes: choices show straight away in the menu-bar / tray menu, and times listed in the menu are on the hour and half hour in every time zone.

## 0.4.8
- On the taskbar: drag the strip onto another monitor's taskbar and it stays there (it used to jump back to the main screen). If that monitor is unplugged, it goes back to the main screen.
- Move off the taskbar no longer leaves the floating window somewhere off-screen (an old place on a monitor that isn't there): it opens in the corner instead. The tray menu also has Bring it back to the main screen's corner.
- No more black box above the strip on computers that can't draw see-through windows (an older graphics driver, remote desktop): the hover card then opens by growing the strip. If a black box still shows, untick See-through hover card in the tray menu.
- The hover card stays in front while you read it: a tooltip or another always-on-top window no longer covers it after a moment.
- ✓ Done and ✓ Today don't complete a task whose File: "" has no link yet (attach the file or paste its link in ClickUp first).

## 0.4.7
- Starting a task (▶ Start, Resume last) for a client with a live No site changes or Work paused notice in the extension asks first.
- Sync everything works the same on Windows and Mac: a Mac file name with a character Windows refuses (such as :) is saved under a name Windows accepts and stays one file; the same file in another upper / lower case or with accents stored the Mac way is no longer copied twice; a file open in another program (Word, say) is simply tried again next time, with no temporary file left behind; Office's own temp files (~WRL….tmp) and the Mac's hidden Icon file are skipped.
- Mac: the menu-bar menu has ⤢ Bigger view (note, comments, files) while a timer runs, even when the floating strip is hidden - the window hides again when you close it.

## 0.4.6
- New ✓ Today button on the hover card (and the bigger view and ▾ menu): completes the task, stops the timer and sets its due date to today - the day it was really finished.
- The hover card's top line shows the task and its client side by side ("Task name… | Client…", the whole of each on hover), so the line below has room for the due date.
- The extension's "Sync everything with my other computers" can now copy your client folders both ways (it reads and writes them through this app, inside the client folders only, keeping each file's date).

## 0.4.5
- Mac: no more "ClickUp Tracker tried to access your data from other apps" warning. To install new versions of the extension for you, the app used to look up the extension's folder in your browsers' settings files, which newer macOS blocks. Now you choose that folder once (it asks when an update arrives, or tray menu › Choose the extension folder for updates), and it is remembered. Windows works as before.

## 0.4.4
- Mac: the time in the menu bar can count the seconds too - tray menu › Show seconds in the menu bar (off at first). It is counted on the Mac from when the timer started, so it adds no calls to ClickUp, and the digits keep the same width so the menu bar does not jiggle.
- Mac: choose what the menu bar shows - tray menu › Menu bar shows › This task and today (as before), This task only, or Today only - for menu bars that are short on room.

## 0.4.3
- Tells the extension which task it sees tracking, so a timer started here or in ClickUp shows on the extension's pages within a minute.
- Safer link with the extension: only Personal ClickUp Manager (the extension this app was set up with, and any you allow) can talk to the app. Any other browser extension that tries gets an Allow / Don't allow question first.

## 0.4.2
- Helps the extension read PHP versions from WordPress when the WordPress sign-ins are in a different Chrome profile: a copy of the extension in that profile picks up the list of sites through this app and hands back only the versions. Only site addresses and version numbers pass through, on this computer only.

## 0.4.1
- The extension can move the files it copied from Slack into a client folder earlier to the Recycle Bin (Trash on Mac) when you ask it to (Clients › Slack › Move to Recycle Bin). Only those files, by exact name, directly in that client's folder, and they can still be restored.

## 0.3.2
- The strip shows this task's time today against its share for one day (its estimate over its working days: a 7h task for a week is 1h24 a day) next to today's total; the hover card adds the overall figure ("Overall 11h 39m / 7h · +4h 39m over").
- Fixed: the hover card could flicker, show squashed or stay open when the pointer moved on and off the strip quickly. It now opens after a short pause and always ends matching where the pointer is.

## 0.3.1
- ✓ Done asks first when the task has nothing to show for it yet (no Description: "…", no File: "…" and no comment) - Complete anyway or Cancel. Follows the extension's setting.

## 0.3.0
- The strip shows the task's time against its estimate AND today's total against your daily target, in the look you pick in the extension (General › Floating tracker › Strip style): batteries (default), Task | Today halves, two thin bars, two rings or edge lines - gently animated unless you switch that off. Its colour goes from light blue to green as you reach the estimate and to red past it, and the face moves with its mood.
- Point at the strip: a card opens just above it (below it if there's no room) with the task name, client and due date, and buttons - ⇄ Extra Task, Stop, Done; ↩ Back to task while on the Extra Task; Start Extra Task / Resume last / next tasks when no timer runs.
- New size "Slim strip" in the tray menu (the default). On a Mac the menu-bar title also shows today's total.

## 0.2.0
- Sits right in the Windows taskbar as a slim strip (task, time, Stop, Done; on a Mac the time is in the menu bar).
- One-click installer: no admin rights needed, starts straight away and with the computer from then on (turn it off in the tray menu).
- Signs in by itself through the Personal ClickUp Manager extension - no token to paste - and follows the extension's "Where the timer shows" setting (Taskbar, Both, Floating window or Neither).

## 0.1.0
- First version: always-on-top ClickUp timer window with the mood face, estimate bar and today's total; Stop / Done / ⇄ Extra / Back to task; comment with screenshots and files; bigger view with note and comments; new-comment badge; next tasks due today; tray menu with size, see-through level, daily target and start with the computer. Windows installer; macOS and Linux through the GitHub Action.
