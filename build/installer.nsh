; Included by electron-builder's NSIS installer (#11).

; Not on an update, which uninstalls the old version silently and keeps the user's choices:
; - Before its files go, the uninstaller runs the app once with --remove-hooks (#7): it takes exactly
;   Terminal-Sessions' entries out of the user's Claude Code settings and Codex hooks.json and forgets the hooks choices,
;   so Claude Code isn't left running hooks for an app that is gone. A one-click uninstaller runs
;   silently (electron-builder sets it silent before this runs), so it can show nothing: if that
;   fails (the settings file isn't plain JSON, is read-only, or the app couldn't start), the reason
;   goes to %TEMP%\Terminal-Sessions-uninstall.log, and the README says how to take them out by hand.
; - It takes out the login item the app registered on its first start (Launch at login), which
;   would otherwise go on naming an exe that is gone.
; - It deletes the copy of the installer that electron-builder keeps for its auto-updater, which
;   this app doesn't use (about 120 MB under %LOCALAPPDATA%\terminal-sessions-updater).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Pushes the exit code ("error" if it couldn't start), then what it printed.
    nsExec::ExecToStack '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-hooks'
    Pop $0
    Pop $1
    ${if} $0 != 0
      FileOpen $2 "$TEMP\Terminal-Sessions-uninstall.log" w
      FileWrite $2 "Terminal-Sessions couldn't take its hooks out of your Claude Code settings (settings.json in ~/.claude, or in CLAUDE_CONFIG_DIR) or Codex hooks (hooks.json in ~/.codex, or in CODEX_HOME). Remove its entries there by hand: each runs Terminal-Sessions.exe with --terminal-sessions-hook.$\r$\n$\r$\nExit code: $0$\r$\n$1$\r$\n"
      FileClose $2
    ${endIf}
    !insertmacro removeLoginItems "Software\Microsoft\Windows\CurrentVersion" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
    !ifdef APP_INSTALLER_STORE_FILE
      Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
      ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $1
      RMDir $1
    !endif
  ${endIf}
!macroend

; Deletes each value under HKCU\<CURRENT_VERSION_KEY>\Run whose command starts with COMMAND (the
; quoted exe, as Electron's setLoginItemSettings writes it, whatever the value's name), and the value
; of the same name under Explorer\StartupApproved\Run, where Task Manager keeps it enabled or
; disabled. The key is a parameter so a test can point it at a key of its own; insert it once per
; section or function (its labels are fixed).
!macro removeLoginItems CURRENT_VERSION_KEY COMMAND
  StrCpy $R1 `${COMMAND}`
  StrLen $R2 $R1
  StrCpy $R0 0
  ts_login_next:
    EnumRegValue $R3 HKCU "${CURRENT_VERSION_KEY}\Run" $R0
    StrCmp $R3 "" ts_login_done
    ReadRegStr $R4 HKCU "${CURRENT_VERSION_KEY}\Run" $R3
    StrCpy $R4 $R4 $R2
    ; StrCmp ignores case, as Windows paths do.
    StrCmp $R4 $R1 0 ts_login_skip
      DeleteRegValue HKCU "${CURRENT_VERSION_KEY}\Run" $R3
      DeleteRegValue HKCU "${CURRENT_VERSION_KEY}\Explorer\StartupApproved\Run" $R3
      Goto ts_login_next ; The values after it moved up one.
    ts_login_skip:
    IntOp $R0 $R0 + 1
    Goto ts_login_next
  ts_login_done:
!macroend
