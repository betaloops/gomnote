; The Windows installer (NSIS 3), compiled by release-windows.mjs, which passes every name and path as a define.
;
; For the current user only, no administrator: %LOCALAPPDATA%\Programs\<Name>. The folder is fixed on purpose: installing and
; uninstalling delete it whole, which must never happen to a folder the user picked.
; The user's data is elsewhere (%LOCALAPPDATA%\<id>) and is never touched here, not even by the uninstaller.
; Silent: setup.exe /S, Uninstall.exe /S. Exit code 2 = the app is open.

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include WinVer.nsh
!include x64.nsh
!include Win\COM.nsh
!include Win\Propkey.nsh

!define EXE "${NAME}.exe"
!define DIR "$LOCALAPPDATA\Programs\${NAME}"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}"
!define APP_ID_KEY "Software\Classes\AppUserModelId\${APP_ID}"

Name "${NAME}"
OutFile "${OUT}"
RequestExecutionLevel user
ManifestDPIAware true
AllowSkipFiles off
BrandingText "${NAME} ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION4}"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} Setup"
VIAddVersionKey CompanyName "${PUBLISHER}"
VIAddVersionKey LegalCopyright "© ${PUBLISHER}"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"

!ifdef SIGN
  !uninstfinalize '${SIGN} "%1"'
!endif

Var updating

; ───────────── pages ─────────────

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEPAGE_TEXT "$(welcomeText)"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
; The "readme" box of the last page, used for the desktop shortcut.
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(desktopShortcut)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION addDesktopShortcut
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(uninstallText)"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW showFinish
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; The language of Windows, English when it is neither.
!insertmacro MUI_LANGUAGE English
!insertmacro MUI_LANGUAGE Vietnamese

LangString welcomeText ${LANG_ENGLISH} "This installs ${NAME} ${VERSION} for your user account. Recordings, notes and models of an earlier version are kept.$\r$\n$\r$\nClick Install to start."
LangString welcomeText ${LANG_VIETNAMESE} "Chương trình này cài ${NAME} ${VERSION} cho tài khoản của bạn. Bản ghi âm, ghi chú và model của bản trước được giữ nguyên.$\r$\n$\r$\nBấm Cài đặt để bắt đầu."
LangString desktopShortcut ${LANG_ENGLISH} "Create a desktop shortcut"
LangString desktopShortcut ${LANG_VIETNAMESE} "Tạo biểu tượng trên màn hình nền"
LangString uninstallText ${LANG_ENGLISH} "This removes ${NAME} from your computer. Your recordings, notes and downloaded models stay in $LOCALAPPDATA\${DATA_DIR}: delete that folder yourself if you no longer need them."
LangString uninstallText ${LANG_VIETNAMESE} "Thao tác này gỡ ${NAME} khỏi máy. Bản ghi âm, ghi chú và model đã tải vẫn còn ở $LOCALAPPDATA\${DATA_DIR}: bạn tự xóa thư mục đó nếu không cần nữa."
LangString running ${LANG_ENGLISH} "${NAME} is open. Right-click its icon near the clock and choose Quit, then click Retry."
LangString running ${LANG_VIETNAMESE} "${NAME} đang mở. Bấm chuột phải vào biểu tượng gần đồng hồ, chọn Thoát, rồi bấm Thử lại."
LangString notRemoved ${LANG_ENGLISH} "Some files of ${NAME} are in use and could not be replaced. Restart the computer and try again."
LangString notRemoved ${LANG_VIETNAMESE} "Một số file của ${NAME} đang được dùng nên không thay được. Khởi động lại máy rồi thử lại."
LangString wrongWindows ${LANG_ENGLISH} "${NAME} needs 64-bit Windows 10 or later."
LangString wrongWindows ${LANG_VIETNAMESE} "${NAME} cần Windows 10 trở lên, bản 64-bit."

; ───────────── shared by the installer and the uninstaller ─────────────

!macro common un
  ; A program that is running cannot be opened for writing. The user quits it: it may be recording.
  Function ${un}waitUntilClosed
    ${DoWhile} ${FileExists} "$INSTDIR\${EXE}"
      ClearErrors
      FileOpen $0 "$INSTDIR\${EXE}" a
      ${IfNot} ${Errors}
        FileClose $0
        ${ExitDo}
      ${EndIf}
      ${If} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(running)" /SD IDCANCEL IDCANCEL`
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${Loop}
  FunctionEnd

  Function ${un}removeProgram
    SetOutPath "$TEMP" ; a folder in use as the current one cannot be deleted
    RMDir /r "$INSTDIR"
    ${If} ${FileExists} "$INSTDIR\${EXE}"
      MessageBox MB_OK|MB_ICONSTOP "$(notRemoved)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  FunctionEnd
!macroend
!insertmacro common ""
!insertmacro common "un."

; A shortcut with the id the app gives its windows: Windows then groups them under it on the taskbar, and shows notifications.
!macro shortcut LNK
  CreateShortcut "${LNK}" "$INSTDIR\${EXE}"
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${LNK}",${STGM_READWRITE})'
      ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
      ${If} $2 P<> 0
        System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r3'
        System::Call '*(&w${NSIS_MAX_STRLEN} "${APP_ID}")p.r4'
        System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_LPWSTR},,p r4)p.r5' ; not &p: that writes a null pointer
        ${IPropertyStore::SetValue} $2 '($3,$5)'
        ${IPropertyStore::Commit} $2 ""
        System::Free $5
        System::Free $4
        System::Free $3
        ${IUnknown::Release} $2 ""
        ${IPersistFile::Save} $1 '("${LNK}",1)'
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

; ───────────── install ─────────────

Function .onInit
  StrCpy $INSTDIR "${DIR}" ; also over setup.exe /D=…
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "$(wrongWindows)" /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
  SetRegView 64
FunctionEnd

Section
  Call waitUntilClosed
  ${If} ${FileExists} "$INSTDIR\${EXE}"
    StrCpy $updating 1
  ${EndIf}
  ; Whole, not file by file: nothing of the old version stays behind.
  Call removeProgram
  SetOutPath "$INSTDIR"
  File /r "${SRC}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  !insertmacro shortcut "$SMPROGRAMS\${NAME}.lnk"

  ; Name and icon on notifications.
  WriteRegStr HKCU "${APP_ID_KEY}" DisplayName "${NAME}"
  WriteRegStr HKCU "${APP_ID_KEY}" IconUri "$INSTDIR\icon.png"

  WriteRegStr HKCU "${UNINSTALL_KEY}" DisplayName "${NAME}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" DisplayVersion "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" DisplayIcon "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" Publisher "${PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" URLInfoAbout "${URL}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" InstallLocation "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" UninstallString '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" QuietUninstallString '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" EstimatedSize ${SIZE_KB}
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" NoModify 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" NoRepair 1
SectionEnd

Function addDesktopShortcut
  !insertmacro shortcut "$DESKTOP\${NAME}.lnk"
FunctionEnd

; An update leaves the desktop as the user has it.
Function showFinish
  ${If} $updating == 1
    SendMessage $mui.FinishPage.ShowReadme ${BM_SETCHECK} ${BST_UNCHECKED} 0
  ${EndIf}
FunctionEnd

; ───────────── uninstall ─────────────

Function un.onInit
  StrCpy $INSTDIR "${DIR}" ; wherever this file was copied to
  SetRegView 64
FunctionEnd

Section Uninstall
  Call un.waitUntilClosed
  Call un.removeProgram
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKCU "${APP_ID_KEY}"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  ; "Start at login" (src/electron/main/presence.ts): Electron names it after the app id
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
SectionEnd
