; Installed in place of the light (Rust) tracker: only one can talk to the extension. It stays installed, so going back is easy.
!macro customInstall
  nsExec::Exec 'taskkill /F /IM "ClickUp-Tracker-Light.exe"'
  Pop $0
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClickUp Tracker Light"
  StrCmp $0 "" +3
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.ClickUp Tracker" '"$INSTDIR\ClickUp Tracker.exe"'
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ClickUp Tracker Light"
!macroend
