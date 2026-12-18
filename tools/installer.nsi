# YConnect NSIS installer (Windows x64, per-user, no administrator required).
#
# Build (normally driven by tools\build.ps1):
#   makensis /DVERSION=0.1.0 tools\installer.nsi
#
# Layout mirrors tools\install.ps1:
#   program files  %LOCALAPPDATA%\Programs\YConnect
#   data           %LOCALAPPDATA%\YConnect   (devices, history, inbox, certs)
#   marker         <install>\yconnect-install.json  (switches data to LOCALAPPDATA)
#   shortcuts      Start Menu (always), Desktop (optional)
#   uninstall      HKCU ...\Uninstall\YConnect + <install>\Uninstall.exe
#
# Silent:   YConnect-<ver>-setup-win-x64.exe /S [/D=<dir>]
# Uninstall (silent keeps data and firewall rules; the GUI uninstaller asks):
#           "<install>\Uninstall.exe" /S
#
# Firewall rules need elevation, so they are an opt-in component here (it
# triggers one UAC prompt) and can also be added later from Settings.
Unicode true

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!ifndef VERSION
  !define VERSION "0.1.0"
!endif
!ifndef APP_SRC
  !define APP_SRC "..\dist\YConnect-${VERSION}-win-x64"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\dist\YConnect-${VERSION}-setup-win-x64.exe"
!endif

!define APP_NAME "YConnect"
!define APP_EXE "YConnect.exe"
!define APP_URL "https://github.com/needyamin/YConnect"
!define APP_PUBLISHER "ANSNEW TECH."
!define APP_COPYRIGHT "Copyright (c) 2026 ANSNEW TECH. MIT license"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\YConnect"
!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define ICON_FILE "..\ui\desktop\icon.ico"

Name "${APP_NAME} ${VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\YConnect"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails nevershow
ShowUninstDetails nevershow
BrandingText "YConnect ${VERSION} - private LAN mesh"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "YConnect"
VIAddVersionKey "FileDescription" "YConnect installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey "LegalCopyright" "${APP_COPYRIGHT}"
VIAddVersionKey "OriginalFilename" "YConnect-${VERSION}-setup-win-x64.exe"

; ---------------------------------------------------------------- MUI ----
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEFINISHPAGE_BITMAP "nsis\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "nsis\welcome.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "nsis\header.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "nsis\header.bmp"
!define MUI_HEADERIMAGE_RIGHT

!define MUI_WELCOMEPAGE_TITLE "Install YConnect ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "YConnect links this PC and your phone directly on your local network: files, remote control, screen view with consent, and power. No account, no cloud, no administrator rights.$\r$\n$\r$\nIt installs for the current user only: program files go to $LOCALAPPDATA\Programs\YConnect and data to $LOCALAPPDATA\YConnect.$\r$\n$\r$\nClick Next to continue."

!define MUI_FINISHPAGE_TITLE "YConnect ${VERSION} is installed"
!define MUI_FINISHPAGE_TEXT "YConnect is ready.$\r$\n$\r$\nOpen it from the Start Menu, then click 'Pair a phone' and enter the address shown on your phone's browser.$\r$\n$\r$\nWindows Firewall rules (private networks only) can be added from Settings > Windows Firewall inside the app - they need administrator approval once."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start YConnect now"
!define MUI_FINISHPAGE_LINK "YConnect on GitHub"
!define MUI_FINISHPAGE_LINK_LOCATION "${APP_URL}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "English"

; ------------------------------------------------------------- helpers ----
!macro ExtractHelpers
  InitPluginsDir
  File /oname=$PLUGINSDIR\stop_app.ps1 "nsis\stop_app.ps1"
  File /oname=$PLUGINSDIR\write_marker.ps1 "nsis\write_marker.ps1"
  File /oname=$PLUGINSDIR\run_elevated.ps1 "nsis\run_elevated.ps1"
!macroend

; ----------------------------------------------------------------- main ----
Section "YConnect (required)" SecMain
  SectionIn RO
  !insertmacro ExtractHelpers

  ; The app minimizes to the background on close, so a running copy under the
  ; target folder is stopped first (launcher and its runtime child).
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop_app.ps1" -Root "$INSTDIR"'
  Pop $0

  ; Replace the folders this installer owns (clean upgrade, no stale files).
  RMDir /r "$INSTDIR\ui"
  RMDir /r "$INSTDIR\tools"
  RMDir /r "$INSTDIR\bin"
  RMDir /r "$INSTDIR\docs"

  SetOutPath "$INSTDIR"
  File /r "${APP_SRC}\*.*"

  ; Install marker: switches the data folder to %LOCALAPPDATA%\YConnect.
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\write_marker.ps1" -Dir "$INSTDIR" -Version "${VERSION}" -Source "nsis"'
  Pop $0

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Start Menu
  CreateDirectory "$SMPROGRAMS"
  CreateShortcut "$SMPROGRAMS\YConnect.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
  CreateShortcut "$SMPROGRAMS\Uninstall YConnect.lnk" "$INSTDIR\Uninstall.exe"

  ; Add/Remove Programs entry (per-user, HKCU). GetSize "/S=0:K" = every file, result in KB.
  ${GetSize} "$INSTDIR" "/S=0:K" $0 $1 $2
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "${APP_URL}"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" $0
SectionEnd

Section /o "Desktop shortcut" SecDesktop
  CreateShortcut "$DESKTOP\YConnect.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0
SectionEnd

Section /o "Start YConnect when I sign in (minimized)" SecAutostart
  WriteRegStr HKCU "${RUN_KEY}" "YConnect" '"$INSTDIR\${APP_EXE}" --minimized'
SectionEnd

Section /o "Add Windows Firewall rules now (asks for administrator approval)" SecFirewall
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\run_elevated.ps1" -Script "$INSTDIR\tools\firewall.ps1" -Action "add" -TrustedLan'
  Pop $0
  ${If} $0 != 0
    DetailPrint "Firewall rules were not added (cancelled or not elevated). Add them later from Settings > Windows Firewall."
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "YConnect itself: the desktop dashboard, the phone web app, the input helper and tools. About 27 MB in $LOCALAPPDATA\Programs\YConnect."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "Put a YConnect shortcut on the desktop."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAutostart} "Start YConnect minimized when you sign in to Windows. You can change this later in Settings > Start with Windows."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecFirewall} "Add the four private-profile firewall rules right now. Needs administrator approval; without them the app still works and offers to add them in Settings."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

; ----------------------------------------------------------- uninstall ----
Function un.onInit
  ; Prefer the recorded install location (the user may have picked another folder).
  ReadRegStr $0 HKCU "${UNINST_KEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Section "Uninstall"
  InitPluginsDir
  File /oname=$PLUGINSDIR\stop_app.ps1 "nsis\stop_app.ps1"
  File /oname=$PLUGINSDIR\run_elevated.ps1 "nsis\run_elevated.ps1"

  ; Stop a running copy under this folder before deleting files.
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop_app.ps1" -Root "$INSTDIR"'
  Pop $0

  ; Firewall rules: only touched when the user agrees (needs admin approval).
  IfFileExists "$INSTDIR\tools\firewall.ps1" 0 fw_done
  IfSilent fw_done
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Remove the YConnect Windows Firewall rules as well?$\r$\n$\r$\nThis asks for administrator approval." IDNO fw_done
  nsExec::ExecToLog 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\run_elevated.ps1" -Script "$INSTDIR\tools\firewall.ps1" -Action "remove"'
  Pop $0
fw_done:

  ; Shortcuts and autostart value.
  Delete "$SMPROGRAMS\YConnect.lnk"
  Delete "$SMPROGRAMS\Uninstall YConnect.lnk"
  Delete "$DESKTOP\YConnect.lnk"
  DeleteRegValue HKCU "${RUN_KEY}" "YConnect"

  ; Data folder: kept by default; asked in the GUI, kept in silent mode.
  IfSilent data_done
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your YConnect data?$\r$\n$\r$\nThis removes $LOCALAPPDATA\YConnect: paired devices, transfer history, inbox files and certificates. Choose No to keep them for a later reinstall." IDNO data_done
  RMDir /r "$LOCALAPPDATA\YConnect"
data_done:

  ; Program files and the Add/Remove Programs entry.
  DeleteRegKey HKCU "${UNINST_KEY}"
  RMDir /r "$INSTDIR"
SectionEnd
