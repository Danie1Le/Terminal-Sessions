; Included by electron-builder's NSIS installer (#11).

; Not on an update, which uninstalls the old version silently and keeps the user's choices:
; - Before its files go, the uninstaller runs the app once with --remove-hooks (#7): it takes exactly
;   Terminal-Sessions' entries out of the user's Claude Code settings and forgets the hooks choice,
;   so Claude Code isn't left running hooks for an app that is gone.
; - It deletes the copy of the installer that electron-builder keeps for its auto-updater, which
;   this app doesn't use (about 120 MB under %LOCALAPPDATA%\terminal-sessions-updater).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-hooks' $0
    ${if} $0 != 0
      DetailPrint "Couldn't remove Terminal-Sessions' Claude Code hooks (exit code $0)"
      ${ifNot} ${Silent}
        MessageBox MB_OK|MB_ICONEXCLAMATION "Terminal-Sessions couldn't take its hooks out of your Claude Code settings (settings.json in ~/.claude, or in CLAUDE_CONFIG_DIR). Remove its entries there by hand."
      ${endIf}
    ${endIf}
    !ifdef APP_INSTALLER_STORE_FILE
      Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
      ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $1
      RMDir $1
    !endif
  ${endIf}
!macroend
