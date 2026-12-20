# ClickUp Tracker changelog

## 0.6.3

- Ranky takes turns with all your marked looks, not only the first 60 (the 0.6.2 download stopped at 60).
- Ranky keeps switching looks at Fast Move speed (it stopped on one look when a look stayed under 2 seconds).
- For a notice or reminder Ranky comes to the bottom-right corner of the screen you are using, then goes back once you have dealt with it. On by default (right-click Ranky > Come to my screen for notices).

## 0.6.2

- Right-click > Look lists all your own looks (pinned first, then one menu per set), not just the first few.
- Ranky's speech bubble and chat sit just above the character's head at every size and look, the bubble only as wide as its words.
- Ranky switches looks on time even while another window has the focus.
- Ranky takes all your marked looks in one go and keeps up with non-stop or frequent Moves.
- Ranky follows the extension's Move speed, and its timed Moves happen at the same moment as the extension's Ranky.
- When your looks take turns, Ranky switches them itself, at the same moment as the extension, and plays each one's Move.
- Ranky changes at once when you pick another of your own looks in the extension, and plays its Move.
- Ranky follows the extension's Moves settings: moves every few minutes, and on or off when a task is done or passes its estimate.
- Your pinned Ranky looks are in the Look menu.
- Ranky sizes: Large is now 1.5 times and Extra large 2 times the normal size.
- Ranky plays its moves when a task crosses its estimate.
- Ranky in your own look is as sharp as in the extension: the Tracker takes the full-quality picture instead of a small copy.
- Ranky switching looks each Move no longer starts the Move twice (no glitch), in step with the extension.

## 0.6.1

- Ranky in your own look is no longer tinted orange or red when a task nears or passes its estimate; the warning still shows by sweating and stomping.

## 0.6.0

- Ranky only catches the mouse where it is drawn (itself, its bubble, its timer): the empty space around it lets clicks through to the window behind (Windows and Mac).

## 0.5.9

- Extra Task names like Daily Extra Tracking or Extra Time Tracking are recognised, so Start Extra Task finds them.

## 0.5.8

- Start, Stop and Complete here show in the extension straight away.
- Completing a task here also sets its due date to the day it was completed, like the extension does.
- Linux: Ranky's Open the dashboard also finds Chromium, Edge and Brave (including Snap and Flatpak), not only Google Chrome.

## 0.5.7

- Ranky's chat no longer flickers or seems to open twice when you click Ranky (Windows, Mac and Linux).
- A notice in Ranky's bubble stays until it times out instead of being swapped for other text a moment later, and long notices end with … (click to read it all in the chat) instead of being cut off mid-line.
- Click a notice in Ranky's bubble to read all of it in Ranky's chat (the bubble shows only its start), with Open in ClickUp when it has a ClickUp link.

## 0.5.6
- Ranky's chat and speech bubble stay in front of Ranky, so a tall look no longer covers the text.
- PC commands (right-click Ranky › Allow PC commands, off until ticked): lock, sleep, mute / volume, open an app or website, close all apps, restart, sign out, shut down, typed or said. The risky ones ask for a yes, and restart / sign out / shut down count down 15 seconds that "stop", "no" or right-click › Cancel stops. Apps are asked to close, never force-closed. On a Mac it asks once for permission to control System Events; on Linux closing apps needs wmctrl.
- Ranky only is the default again for people who had the strip from before: the first start of this version forgets the strip's old place, docking and shown / hidden state (as on a fresh install; your sign-in and Ranky's place stay), and no strip appears while Ranky is loading. It shows only if Ranky is off in the extension or hasn't appeared after 90 seconds. Right-click Ranky › Show taskbar tracker brings it back, wherever you put it.
- Hi Ranky: right-click Ranky › Listen for "Hi Ranky" (off until ticked). Say "Hi Ranky" and ask out loud; Ranky's eyes widen while it listens, glance around while it thinks, and it answers out loud, then listens briefly for a follow-up ("Bye Ranky" ends it). "Ranky stop" / "wait Ranky" cut it off while it talks or thinks; "are you listening Ranky" and "OK Ranky" wake it too. While talking, Ranky's window grows upward (kept on the screen, Ranky stays put) so the whole answer can be read, then shrinks back. The question ends about a second after you stop speaking (room noise used to keep it open for many seconds).
- Hi Ranky understands you much better: the question is written down by Whisper base.en (OpenAI's open speech model, run on this computer), which handles accents and noise far better than the small model that still listens for "Hi Ranky". It is downloaded once in the background (about 79 MB, each file checked); until then the small model hears the question too.
- Hi Ranky no longer answers "I can't reach the extension" (and no longer switches voices) for the first minute after the Tracker starts: any message from Chrome now tells it the extension is there. Ranky's own voice no longer cuts itself off as "Ranky stop" (while it talks, only the whole phrase counts). The question goes to Whisper as soon as you stop talking. How long each step took is kept in the Tracker's ears/timing.log (times only).
- Ranky only: a bubble's top is no longer cut off, and the timer bar under Ranky fits (Stop / Done only while a task runs). Speech is recognised on this computer only with an offline English model (one-time 40 MB download, checked against a pinned fingerprint). Mac asks for the microphone once; on Windows the microphone must be allowed for desktop apps.
- Right-click Ranky › Voice: pick Ranky's voice and style (Bright, Tiny robot, Friendly, Calm); a sample is said in the new voice.
- Ranky shows as soon as the Tracker starts (it remembers its last look), instead of the strip until Chrome connects; opening the Tracker again brings Ranky, not the strip. A Ranky with no picture is never shown (the last good one is used, else the strip).
- More than one screen: Ranky comes to the screen your mouse is on for a notice or reminder and goes back once you've seen it. Off unless you tick Right-click Ranky > Come to my screen for notices.
- Light Ranky (was Calm) in Ranky's right-click menu: nothing animates, for slow computers; chat, tasks and notices work the same.
- Reminders come in Ranky's bubble with Snooze 10 min and Done (the bubble stays until you pick one); a notice comes once, from Ranky or as a pop-up, never both. With Ranky hidden the computer's own notification shows it instead (also for one that arrived the moment Ranky was hidden).
- Ranky only is the default on every system: just Ranky shows. Show taskbar tracker (right-click Ranky or the tray icon) brings the strip back; the strip also shows while Ranky can't (before the extension is linked, or with Ranky hidden). The tray has one Show taskbar tracker switch instead of Show / Hide tracker.
- Ranky plays its look's own special move with its weapon in hand: triple-click it, or right-click > Play > Special move (also now and then, and when a task is done) and shows the same face as the extension's Ranky after news.
- Ranky's chat: attach pictures or text files (paperclip, Ctrl+V a screenshot, or drop files), longer questions and answers, and Ranky answers general questions too.
- Ranky only (tray menu or right-click Ranky): the strip hides, the timer shows under Ranky with Stop / Done on hover, and Ranky's window has Chat, Task and New task tabs (the bigger view and the new-task form, placed next to Ranky). Right-click Ranky > Size: Small, Normal, Large, Extra large.
- Ranky takes the extension's palette colour and the same face as the sidebar Ranky, says hi now and then while it waves, and has a Calm switch in its right-click menu (kept in step with the extension). Its chat's speaker button turns on Talk (the extension reads answers in the voice picked there), and the microphone sits next to Send. Ranky can bring notifications in its bubble instead of pop-ups (click it to open the task), and gets crosser the longer a task runs past its estimate. New right-click switches: Bring my notifications, Talk, Say notifications out loud. The strip's mood face is now a round Ranky face in Ranky's colour: click it and Ranky pops out of the strip onto the desktop with a puff of sparkles; click it again and Ranky shrinks back into the strip. Ranky is on by default. The chat's microphone now works on Windows, Mac and Linux: Chrome hears the question in a small "Ranky is listening" window and Ranky's chat sends it. Dragging Ranky makes it look surprised and wriggle its arms, boots and tail. Fixed a crash when Ranky flew in or out near the left edge of the screen. Looks, Calm and the chat now sync with the extension within a second, a look picked here no longer flips back to the old one while dragging, and Ranky's speech bubble is dark in dark mode and light in light mode, with a pointer to Ranky.
- Ranky's chat shows the tracker at the top: the task's time against its estimate, today's total against your daily target with its own bar, and Stop and Done buttons. When nothing is running it says so and "Pick a task to start" opens the Task tab.
- Ranky's chat tracker looks like the taskbar's: two coloured bars (the task against its estimate, today against your target) that turn from blue to green, then amber and red when over, with the full task name on hover.
- Stop and Done in Ranky's chat say what happened, and the File / nothing-to-show warnings now show over the chat even when the taskbar strip is hidden. Done stops the timer, sets the due date to today and completes the task.
- ✨ Client Description: in the task details (Ranky's ⏱ Task tab › Description) one click opens the editor and the AI fills it from the Description; check it, then Save. Needs Chrome with the extension open.
- Ranky's chat has the taskbar tracker's card at the top: the task with its client, due / start / estimate / status, the two bars, Start and Due dates (the tracker's calendar), Extra Task (an optional note, then Start), Meet, ■ Stop, ✓ Done and the ▾ menu (Stop and Done as icons so they always fit; comments stay in the Task tab); with no timer, the next tasks to start, New task, Start Extra Task, Meeting and Resume last. The chat window is a little bigger to fit it.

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
