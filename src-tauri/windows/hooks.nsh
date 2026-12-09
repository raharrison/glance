; Installer hooks for the NSIS installer (tauri.conf.json: bundle.windows.nsis.installerHooks).
; "Open with Glance" in File Explorer's right-click menu: on folders, on the background of an open
; folder and on drives. SHCTX is HKCU for a per-user install (the default) and HKLM for a per-machine
; one. On Windows 11 the entries are under "Show more options" (the classic menu).

!macro GLANCE_MENU_ENTRY KEY
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Glance" "" "Open with Glance"
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Glance" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\${KEY}\shell\Glance\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%V$\""
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro GLANCE_MENU_ENTRY "Directory"
  !insertmacro GLANCE_MENU_ENTRY "Directory\Background"
  !insertmacro GLANCE_MENU_ENTRY "Drive"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DeleteRegKey SHCTX "Software\Classes\Directory\shell\Glance"
  DeleteRegKey SHCTX "Software\Classes\Directory\Background\shell\Glance"
  DeleteRegKey SHCTX "Software\Classes\Drive\shell\Glance"
!macroend
