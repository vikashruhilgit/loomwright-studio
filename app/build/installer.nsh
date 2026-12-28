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
      ClearErrors
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" uninstall' $R0
      ${if} ${Errors}
        StrCpy $R0 1
      ${endIf}
      RMDir /r "$TEMP\loomwright-studio-uninstall"
      ; The numbers are in app/electron/uninstall/index.ts.
      ${if} $R0 == 3
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" keeper'
        Quit
      ${endIf}
      ${if} $R0 != 0
        MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "Studio couldn't ask about your projects and data, so they stay on this PC. Uninstall the app?" IDOK +2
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
    ; Studio's links, unless they open another copy of Studio.
    ReadRegStr $R0 HKCU "Software\Classes\loomwright-studio\shell\open\command" ""
    StrLen $R1 '"$INSTDIR\'
    StrCpy $R0 $R0 $R1
    ${if} $R0 == '"$INSTDIR\'
      DeleteRegKey HKCU "Software\Classes\loomwright-studio"
    ${endIf}
  ${endIf}
!macroend
