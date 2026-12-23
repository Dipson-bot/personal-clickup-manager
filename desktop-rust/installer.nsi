; The light tracker's installer for Windows: for this user only, no admin rights.
;   makensis -DVERSION=0.7.0 -DEXE=target\release\clickup-tracker.exe -DOUT=target\ClickUp-Tracker-Light-Setup.exe installer.nsi
; /S = without a window; /NOSTART = copies the files only, closes and starts nothing (tests)
Unicode true
!include FileFunc.nsh
!include LogicLib.nsh
!define NAME "ClickUp Tracker Light"
!define FILE "ClickUp-Tracker-Light.exe"
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}"
!define RUN "Software\Microsoft\Windows\CurrentVersion\Run"
Name "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "icons\icon.ico"
UninstallIcon "icons\icon.ico"
AutoCloseWindow true
ShowInstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "MIT License"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Var Quiet
Var Auto

!macro Close un
Function ${un}CloseLight
  nsExec::Exec 'taskkill /F /IM "${FILE}"'
  Pop $0
  Sleep 400
FunctionEnd
!macroend
!insertmacro Close ""
!insertmacro Close "un."

Section
  ${GetParameters} $1
  ClearErrors
  ${GetOptions} $1 "/NOSTART" $2
  ${If} ${Errors}
    StrCpy $Quiet 0
  ${Else}
    StrCpy $Quiet 1
  ${EndIf}
  ${If} $Quiet = 0
    ; only one can talk to the extension. The full tracker stays installed, so going back is one click in the Start menu
    nsExec::Exec 'taskkill /F /T /IM "ClickUp Tracker.exe"'
    Pop $0
    Call CloseLight
  ${EndIf}
  SetOutPath "$INSTDIR"
  ClearErrors
  File "/oname=${FILE}" "${EXE}"
  File "icons\icon.ico"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "The files couldn't be written. Close ${NAME} and try again." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${FILE}" "" "$INSTDIR\icon.ico"
  ; starts with Windows in place of the full one; installing it again keeps what was chosen
  ReadRegStr $3 HKCU "${UNINST}" "UninstallString"
  StrCpy $Auto ""
  ${If} $Quiet = 0
    ReadRegStr $Auto HKCU "${RUN}" "electron.app.ClickUp Tracker"
  ${EndIf}
  ${If} $3 == ""
  ${OrIf} $Auto != ""
    WriteRegStr HKCU "${RUN}" "${NAME}" '"$INSTDIR\${FILE}" --auto'
  ${EndIf}
  ${If} $Quiet = 0
    DeleteRegValue HKCU "${RUN}" "electron.app.ClickUp Tracker"
  ${EndIf}
  WriteRegStr HKCU "${UNINST}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST}" "Publisher" "Dipson-bot"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST}" "EstimatedSize" 4000
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
  ${If} $Quiet = 0
    Exec '"$INSTDIR\${FILE}"'
  ${EndIf}
SectionEnd

; the settings stay, as with the full tracker
Section Uninstall
  Call un.CloseLight
  Delete "$INSTDIR\${FILE}"
  Delete "$INSTDIR\${FILE}.old"
  Delete "$INSTDIR\${FILE}.new"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  DeleteRegValue HKCU "${RUN}" "${NAME}"
  DeleteRegKey HKCU "${UNINST}"
SectionEnd
