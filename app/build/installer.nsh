; What Studio adds to electron-builder's installer (docs/architecture/windows-installer.md). Only the uninstaller has more.
; An update runs the old uninstaller too, with --updated: nothing here may happen then.

; Before anything is removed. The app itself asks what happens to the projects and data, and deletes them if it is told to.
!macro customUnInit
  ${ifNot} ${isUpdated}
    ; ${Silent} is always true by now, so this looks at what the uninstaller was started with.
    ClearErrors
    ${GetParameters} $R0
    ${GetOptions} $R0 "/S" $R1
    ${if} ${Errors}
      ; Its folder has a name nobody can guess, and NSIS deletes it at the end.
      InitPluginsDir
      ClearErrors
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" uninstall "$PLUGINSDIR\question"' $R0
      ${if} ${Errors}
        StrCpy $R0 1
      ${endIf}
      ; The numbers are in app/electron/uninstall/index.ts.
      ${if} $R0 == 11
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" keeper'
        Quit
      ${endIf}
      ${if} $R0 != 10
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "The question about your projects and data didn't work. Going on now removes only the app. Uninstall it?" IDOK +2
        Quit
      ${endIf}
    ${endIf}
  ${endIf}
!macroend

; What the app wrote into Windows' registry about itself, for this user.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "dev.loomwright.studio.keeper"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "dev.loomwright.studio"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "dev.loomwright.studio.keeper"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "dev.loomwright.studio"
    ; A first start that is still waiting for Windows to restart.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "dev.loomwright.studio.setup"
    Delete "$LOCALAPPDATA\LoomwrightStudio\setup.json"
    ; Where Studio's Linux was. Without /r this removes only an empty folder, so a Linux that stays is safe.
    RMDir "$LOCALAPPDATA\LoomwrightStudio\linux"
    RMDir "$LOCALAPPDATA\LoomwrightStudio"
    ; Studio's links, unless they open another copy of Studio.
    ReadRegStr $R0 HKCU "Software\Classes\loomwright-studio\shell\open\command" ""
    StrLen $R1 '"$INSTDIR\'
    StrCpy $R0 $R0 $R1
    ${if} $R0 == '"$INSTDIR\'
      DeleteRegKey HKCU "Software\Classes\loomwright-studio"
    ${endIf}
  ${endIf}
!macroend
