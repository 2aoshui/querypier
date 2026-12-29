; QueryPier custom NSIS UI for both the assisted installer and uninstaller.
; Included by electron-builder before MUI2.nsh and assistedInstaller.nsh.

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

; Match QueryPier's light-theme surface and ink palette.
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "202437"

; Dedicated uninstaller header banner and DPI-safe bitmap scaling.
!define MUI_HEADERIMAGE_UNBITMAP "${BUILD_RESOURCES_DIR}\uninstallerHeader.bmp"
!define MUI_HEADERIMAGE_BITMAP_STRETCH "AspectFitHeight"
!define MUI_HEADERIMAGE_UNBITMAP_STRETCH "AspectFitHeight"
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH "FitControl"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP_STRETCH "FitControl"

!ifndef BUILD_UNINSTALLER
  !define MUI_ABORTWARNING
  !define MUI_ABORTWARNING_CANCEL_DEFAULT
  !define MUI_CUSTOMFUNCTION_GUIINIT "qpOnGuiInit"
!else
  !define MUI_UNABORTWARNING
  !define MUI_UNABORTWARNING_CANCEL_DEFAULT
  !define MUI_CUSTOMFUNCTION_UNGUIINIT "un.qpOnGuiInit"
!endif

; ---------------------------------------------------------------------------
; Installer Welcome Page
; ---------------------------------------------------------------------------
!macro customWelcomePage
  Var qpWelcomeSkippedInInner

  Function qpWelcomePre
    ${if} ${isUpdated}
      Abort
    ${endif}
    ${if} ${UAC_IsInnerInstance}
    ${andIf} $qpWelcomeSkippedInInner != "1"
      StrCpy $qpWelcomeSkippedInInner "1"
      Abort
    ${endif}
  FunctionEnd

  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TITLE "$(QP_WELCOME_TITLE)"
  !define MUI_WELCOMEPAGE_TEXT "$(QP_WELCOME_TEXT)"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE qpWelcomePre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW qpWelcomeShow
  !insertmacro MUI_PAGE_WELCOME

  Function qpWelcomeShow
    SetCtlColors $mui.WelcomePage.Title "202437" "${MUI_BGCOLOR}"
    SetCtlColors $mui.WelcomePage.Text "404B61" "${MUI_BGCOLOR}"
  FunctionEnd
!macroend

; ---------------------------------------------------------------------------
; Installer Finish Page
; ---------------------------------------------------------------------------
!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_TEXT "$(QP_FINISH_RUN)"
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif

  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TITLE "$(QP_FINISH_TITLE)"
  !define MUI_FINISHPAGE_TEXT "$(QP_FINISH_TEXT)"
  !define MUI_FINISHPAGE_LINK "$(QP_FINISH_LINK)"
  !define MUI_FINISHPAGE_LINK_LOCATION "https://github.com/2aoshui/querypier"
  !define MUI_FINISHPAGE_LINK_COLOR "704ACD"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW qpFinishShow
  !insertmacro MUI_PAGE_FINISH

  Function qpFinishShow
    SetCtlColors $mui.FinishPage.Title "202437" "${MUI_BGCOLOR}"
    SetCtlColors $mui.FinishPage.Text "404B61" "${MUI_BGCOLOR}"
  FunctionEnd
!macroend

; ---------------------------------------------------------------------------
; Uninstaller Welcome Page + Uninstall Options Page
; ---------------------------------------------------------------------------
!macro customUnWelcomePage
  Var qpDeleteUserData
  Var qpOptDialog
  Var qpOptCheck
  Var qpOptHint
  Var qpOptPathFont

  Function un.qpWelcomePre
    ${if} ${isUpdated}
      Abort
    ${endif}
  FunctionEnd

  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TITLE "$(QP_UN_WELCOME_TITLE)"
  !define MUI_WELCOMEPAGE_TEXT "$(QP_UN_WELCOME_TEXT)"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE un.qpWelcomePre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.qpWelcomeShow
  !insertmacro MUI_UNPAGE_WELCOME

  Function un.qpWelcomeShow
    SetCtlColors $mui.WelcomePage.Title "202437" "${MUI_BGCOLOR}"
    SetCtlColors $mui.WelcomePage.Text "404B61" "${MUI_BGCOLOR}"
  FunctionEnd

  Function un.qpOptionsToggle
    ${NSD_GetState} $qpOptCheck $0
    ${if} $0 == ${BST_CHECKED}
      StrCpy $qpDeleteUserData "1"
      SetCtlColors $qpOptHint "C64158" "transparent"
      ${NSD_SetText} $qpOptHint "$(QP_UN_OPT_DATA_WARN)"
    ${else}
      StrCpy $qpDeleteUserData "0"
      SetCtlColors $qpOptHint "67738A" "transparent"
      ${NSD_SetText} $qpOptHint "$(QP_UN_OPT_DATA_KEEP)"
    ${endif}
    ShowWindow $qpOptHint ${SW_HIDE}
    ShowWindow $qpOptHint ${SW_SHOW}
  FunctionEnd

  Function un.qpOptionsCreate
    ${if} ${isUpdated}
    ${orIf} ${Silent}
      Abort
    ${endif}

    !insertmacro MUI_HEADER_TEXT "$(QP_UN_OPT_HEADER)" "$(QP_UN_OPT_SUBHEADER)"

    nsDialogs::Create 1018
    Pop $qpOptDialog
    ${if} $qpOptDialog == error
      Abort
    ${endif}

    ; Section 1: Installation target summary
    ${NSD_CreateGroupBox} 0u 2u 100% 54u "$(QP_UN_OPT_SUMMARY_TITLE)"
    Pop $0
    SetCtlColors $0 "202437" "transparent"

    ${NSD_CreateLabel} 10u 16u 276u 13u "$INSTDIR"
    Pop $0
    CreateFont $qpOptPathFont "$(^Font)" "9" "700"
    SendMessage $0 ${WM_SETFONT} $qpOptPathFont 0
    SetCtlColors $0 "202437" "transparent"

    ${NSD_CreateLabel} 10u 31u 276u 20u "$(QP_UN_OPT_SUMMARY_DESC)"
    Pop $0
    SetCtlColors $0 "404B61" "transparent"

    ; Section 2: Local user data handling (preserved by default)
    ${NSD_CreateGroupBox} 0u 64u 100% 68u "$(QP_UN_OPT_DATA_TITLE)"
    Pop $0
    SetCtlColors $0 "202437" "transparent"

    ${NSD_CreateCheckbox} 10u 79u 276u 14u "$(QP_UN_OPT_DELETE_DATA)"
    Pop $qpOptCheck
    SetCtlColors $qpOptCheck "202437" "transparent"
    ${NSD_OnClick} $qpOptCheck un.qpOptionsToggle

    ${NSD_CreateLabel} 22u 96u 264u 30u "$(QP_UN_OPT_DATA_KEEP)"
    Pop $qpOptHint

    ${if} $qpDeleteUserData == "1"
      ${NSD_Check} $qpOptCheck
      SetCtlColors $qpOptHint "C64158" "transparent"
      ${NSD_SetText} $qpOptHint "$(QP_UN_OPT_DATA_WARN)"
    ${else}
      SetCtlColors $qpOptHint "67738A" "transparent"
    ${endif}

    nsDialogs::Show
  FunctionEnd

  Function un.qpOptionsLeave
    ${NSD_GetState} $qpOptCheck $0
    ${if} $0 == ${BST_CHECKED}
      StrCpy $qpDeleteUserData "1"
    ${else}
      StrCpy $qpDeleteUserData "0"
    ${endif}
  FunctionEnd

  UninstPage custom un.qpOptionsCreate un.qpOptionsLeave
!macroend

; ---------------------------------------------------------------------------
; Uninstaller Finish Page (runs right before MUI_UNPAGE_FINISH)
; ---------------------------------------------------------------------------
!macro customUninstallPage
  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TITLE "$(QP_UN_FINISH_TITLE)"
  !define MUI_FINISHPAGE_TEXT "$(QP_UN_FINISH_TEXT)"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW un.qpFinishShow
!macroend

; ---------------------------------------------------------------------------
; Cross-drive safe file removal during upgrades (e.g. D:\QueryPier vs C:\Temp)
; ---------------------------------------------------------------------------
!macro customRemoveFiles
  ${if} ${isUpdated}
    StrCpy $0 "$INSTDIR" 2
    StrCpy $1 "$PLUGINSDIR" 2
    ${if} $0 == $1
      CreateDirectory "$PLUGINSDIR\old-install"

      Push ""
      Call un.atomicRMDir
      Pop $R0

      ${if} $R0 != 0
        DetailPrint "File is busy, aborting: $R0"

        Push ""
        Call un.restoreFiles
        Pop $R0

        Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
      ${endif}
    ${else}
      DetailPrint "Cross-drive update detected ($0 -> $1), removing previous files in place."
    ${endif}
  ${endif}

  SetOutPath $TEMP
  RMDir /r $INSTDIR
!macroend

; Recover cleanly when upgrading from an older uninstaller (<= 0.4.2) installed on another drive
!macro qpHandleOldUninstall
  ${if} ${Errors}
    DetailPrint `Uninstall was not successful. Not able to launch uninstaller!`
  ${elseif} $R0 != 0
    !insertmacro readReg $2 "$rootKey_uninstallResult" "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $2 == ""
      StrCpy $2 "$INSTDIR"
    ${endif}
    StrCpy $0 "$2" 2
    StrCpy $1 "$PLUGINSDIR" 2
    ${if} $0 != $1
    ${andIf} $2 != ""
    ${andIf} ${FileExists} "$2\${APP_EXECUTABLE_FILENAME}"
      DetailPrint "Previous uninstaller failed across drives ($0 -> $1); cleaning $2 directly."
      RMDir /r "$2"
    ${else}
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed): $R0"
      DetailPrint `Uninstall was not successful. Uninstaller error code: $R0.`
      SetErrorLevel 2
      Quit
    ${endif}
  ${endif}
!macroend

!macro customUnInstallCheck
  !insertmacro qpHandleOldUninstall
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro qpHandleOldUninstall
!macroend

; ---------------------------------------------------------------------------
; Optional User Data Cleanup on Manual Uninstall
; ---------------------------------------------------------------------------
!macro customUnInstall
  ${if} $qpDeleteUserData == "1"
  ${andIfNot} ${isUpdated}
  ${andIfNot} ${Silent}
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend

; ---------------------------------------------------------------------------
; Post-Language Styling Hooks & Localized Strings (en_US / zh_CN / zh_TW)
; ---------------------------------------------------------------------------
!macro customHeader
  BrandingText "$(QP_BRANDING)"

  !ifndef BUILD_UNINSTALLER
    Function qpOnGuiInit
      SetCtlColors $mui.Header.Text "202437" "${MUI_BGCOLOR}"
      SetCtlColors $mui.Header.SubText "67738A" "${MUI_BGCOLOR}"
      SetCtlColors $mui.Branding.Text "7E889B" "transparent"
    FunctionEnd
  !else
    Function un.qpOnGuiInit
      SetCtlColors $mui.Header.Text "202437" "${MUI_BGCOLOR}"
      SetCtlColors $mui.Header.SubText "67738A" "${MUI_BGCOLOR}"
      SetCtlColors $mui.Branding.Text "7E889B" "transparent"
    FunctionEnd

    Function un.qpFinishShow
      SetCtlColors $mui.FinishPage.Title "202437" "${MUI_BGCOLOR}"
      SetCtlColors $mui.FinishPage.Text "404B61" "${MUI_BGCOLOR}"
      ${if} $qpDeleteUserData == "1"
        ${NSD_SetText} $mui.FinishPage.Text "$(QP_UN_FINISH_TEXT_PURGED)"
      ${endif}
    FunctionEnd
  !endif

  ; --- English (1033) ---
  LangString QP_BRANDING ${LANG_ENGLISH} "${PRODUCT_NAME} ${VERSION} · SSH & Database Workbench"
  LangString QP_WELCOME_TITLE ${LANG_ENGLISH} "Welcome to ${PRODUCT_NAME} ${VERSION}"
  LangString QP_WELCOME_TEXT ${LANG_ENGLISH} "This wizard will install ${PRODUCT_NAME} on your computer.$\r$\n$\r$\n${PRODUCT_NAME} brings SSH terminals, SFTP file management, SQL queries, and NoSQL tools together in one fast local desktop workspace.$\r$\n$\r$\nClick Next to choose installation options and get started."
  LangString QP_FINISH_TITLE ${LANG_ENGLISH} "${PRODUCT_NAME} is ready"
  LangString QP_FINISH_TEXT ${LANG_ENGLISH} "${PRODUCT_NAME} ${VERSION} has been installed on your computer.$\r$\n$\r$\nOn first launch, local sample SQLite databases will be prepared automatically without connecting to any remote server.$\r$\n$\r$\nClick Finish to close this wizard."
  LangString QP_FINISH_RUN ${LANG_ENGLISH} "Launch ${PRODUCT_NAME} now"
  LangString QP_FINISH_LINK ${LANG_ENGLISH} "View documentation & releases on GitHub"
  LangString QP_UN_WELCOME_TITLE ${LANG_ENGLISH} "Uninstall ${PRODUCT_NAME}"
  LangString QP_UN_WELCOME_TEXT ${LANG_ENGLISH} "This wizard will remove ${PRODUCT_NAME} application files and shortcuts from your computer.$\r$\n$\r$\nYour local connection profiles, host keys, and sample databases in %APPDATA%\QueryPier are preserved by default. You can choose whether to clear them in the next step."
  LangString QP_UN_OPT_HEADER ${LANG_ENGLISH} "Uninstall Options"
  LangString QP_UN_OPT_SUBHEADER ${LANG_ENGLISH} "Review the installation path and choose whether to remove local data."
  LangString QP_UN_OPT_SUMMARY_TITLE ${LANG_ENGLISH} "Installation to remove"
  LangString QP_UN_OPT_SUMMARY_DESC ${LANG_ENGLISH} "Application binaries, desktop shortcut, and Start Menu entry will be removed."
  LangString QP_UN_OPT_DATA_TITLE ${LANG_ENGLISH} "Local workspace data"
  LangString QP_UN_OPT_DELETE_DATA ${LANG_ENGLISH} "Also delete local profiles and sample data (%APPDATA%\QueryPier)"
  LangString QP_UN_OPT_DATA_KEEP ${LANG_ENGLISH} "Your saved profiles, groups, SSH known hosts, and SQLite samples will be kept so you can resume if you reinstall later."
  LangString QP_UN_OPT_DATA_WARN ${LANG_ENGLISH} "Warning: All saved profiles, groups, SSH known hosts, and local SQLite databases under %APPDATA%\QueryPier will be permanently deleted."
  LangString QP_UN_FINISH_TITLE ${LANG_ENGLISH} "${PRODUCT_NAME} has been uninstalled"
  LangString QP_UN_FINISH_TEXT ${LANG_ENGLISH} "${PRODUCT_NAME} has been removed from your computer.$\r$\n$\r$\nYour local settings and sample data remain safely stored in %APPDATA%\QueryPier.$\r$\n$\r$\nClick Finish to close this wizard."
  LangString QP_UN_FINISH_TEXT_PURGED ${LANG_ENGLISH} "${PRODUCT_NAME} and its local workspace data have been completely removed from your computer.$\r$\n$\r$\nClick Finish to close this wizard."

  ; --- Simplified Chinese (2052) ---
  LangString QP_BRANDING ${LANG_SIMPCHINESE} "${PRODUCT_NAME} ${VERSION} · 栈桥"
  LangString QP_WELCOME_TITLE ${LANG_SIMPCHINESE} "欢迎安装 ${PRODUCT_NAME} ${VERSION}"
  LangString QP_WELCOME_TEXT ${LANG_SIMPCHINESE} "本向导将把 ${PRODUCT_NAME}（栈桥）安装到您的计算机。$\r$\n$\r$\n${PRODUCT_NAME} 将 SSH 终端、SFTP 文件管理、SQL 查询与 NoSQL 工具整合在同一桌面工作台中，轻量、高效、本地运行。$\r$\n$\r$\n点击「下一步」选择安装范围与目录。"
  LangString QP_FINISH_TITLE ${LANG_SIMPCHINESE} "${PRODUCT_NAME} 已安装完成"
  LangString QP_FINISH_TEXT ${LANG_SIMPCHINESE} "${PRODUCT_NAME} ${VERSION} 已成功安装到您的计算机。$\r$\n$\r$\n首次启动时将自动准备本地 SQLite 示例库，不会主动连接任何远程服务器。$\r$\n$\r$\n点击「完成」关闭安装向导。"
  LangString QP_FINISH_RUN ${LANG_SIMPCHINESE} "立即启动 ${PRODUCT_NAME}"
  LangString QP_FINISH_LINK ${LANG_SIMPCHINESE} "查看使用说明与版本动态（GitHub）"
  LangString QP_UN_WELCOME_TITLE ${LANG_SIMPCHINESE} "卸载 ${PRODUCT_NAME}"
  LangString QP_UN_WELCOME_TEXT ${LANG_SIMPCHINESE} "本向导将从您的计算机移除 ${PRODUCT_NAME} 的程序文件与快捷方式。$\r$\n$\r$\n您的连接配置、分组、SSH 主机指纹与本地示例库默认保留在 %APPDATA%\QueryPier 中，您可在下一步自主决定是否一并清理。"
  LangString QP_UN_OPT_HEADER ${LANG_SIMPCHINESE} "卸载选项"
  LangString QP_UN_OPT_SUBHEADER ${LANG_SIMPCHINESE} "确认将移除的安装目录，并选择是否清理本机用户数据。"
  LangString QP_UN_OPT_SUMMARY_TITLE ${LANG_SIMPCHINESE} "将要移除的程序位置"
  LangString QP_UN_OPT_SUMMARY_DESC ${LANG_SIMPCHINESE} "卸载过程会移除程序目录、桌面快捷方式与开始菜单入口。"
  LangString QP_UN_OPT_DATA_TITLE ${LANG_SIMPCHINESE} "本地工作区数据"
  LangString QP_UN_OPT_DELETE_DATA ${LANG_SIMPCHINESE} "同时删除本地配置与示例库（%APPDATA%\QueryPier）"
  LangString QP_UN_OPT_DATA_KEEP ${LANG_SIMPCHINESE} "默认保留连接配置、分组、SSH 主机指纹与示例数据，后续重新安装后可直接继续使用。"
  LangString QP_UN_OPT_DATA_WARN ${LANG_SIMPCHINESE} "注意：勾选后将永久删除 %APPDATA%\QueryPier 下的所有连接配置、分组、主机指纹与示例库，删除后无法恢复。"
  LangString QP_UN_FINISH_TITLE ${LANG_SIMPCHINESE} "${PRODUCT_NAME} 已完成卸载"
  LangString QP_UN_FINISH_TEXT ${LANG_SIMPCHINESE} "${PRODUCT_NAME} 已从您的计算机安全移除。$\r$\n$\r$\n您的本地配置与示例库仍保留在 %APPDATA%\QueryPier 中，随时可以重新安装继续使用。$\r$\n$\r$\n点击「完成」关闭向导。"
  LangString QP_UN_FINISH_TEXT_PURGED ${LANG_SIMPCHINESE} "${PRODUCT_NAME} 程序文件及本机工作区数据已全部清理完成。$\r$\n$\r$\n感谢使用，点击「完成」关闭向导。"

  ; --- Traditional Chinese (1028) ---
  LangString QP_BRANDING ${LANG_TRADCHINESE} "${PRODUCT_NAME} ${VERSION} · 棧橋"
  LangString QP_WELCOME_TITLE ${LANG_TRADCHINESE} "歡迎安裝 ${PRODUCT_NAME} ${VERSION}"
  LangString QP_WELCOME_TEXT ${LANG_TRADCHINESE} "本精靈將把 ${PRODUCT_NAME}（棧橋）安裝到您的電腦。$\r$\n$\r$\n${PRODUCT_NAME} 將 SSH 終端機、SFTP 檔案管理、SQL 查詢與 NoSQL 工具整合於同一桌面工作台。$\r$\n$\r$\n請按「下一步」選擇安裝選項與目錄。"
  LangString QP_FINISH_TITLE ${LANG_TRADCHINESE} "${PRODUCT_NAME} 已安裝完成"
  LangString QP_FINISH_TEXT ${LANG_TRADCHINESE} "${PRODUCT_NAME} ${VERSION} 已成功安裝到您的電腦。$\r$\n$\r$\n首次啟動時將自動建立本機 SQLite 範例資料庫，不會主動連線至任何遠端伺服器。$\r$\n$\r$\n請按「完成」關閉安裝精靈。"
  LangString QP_FINISH_RUN ${LANG_TRADCHINESE} "立即啟動 ${PRODUCT_NAME}"
  LangString QP_FINISH_LINK ${LANG_TRADCHINESE} "檢視使用說明與版本更新（GitHub）"
  LangString QP_UN_WELCOME_TITLE ${LANG_TRADCHINESE} "解除安裝 ${PRODUCT_NAME}"
  LangString QP_UN_WELCOME_TEXT ${LANG_TRADCHINESE} "本精靈將從您的電腦移除 ${PRODUCT_NAME} 程式檔案與捷徑。$\r$\n$\r$\n您的連線設定、分組、SSH 主機指紋與範例資料庫預設會保留在 %APPDATA%\QueryPier 中，您可在下一步決定是否一併清除。"
  LangString QP_UN_OPT_HEADER ${LANG_TRADCHINESE} "解除安裝選項"
  LangString QP_UN_OPT_SUBHEADER ${LANG_TRADCHINESE} "確認將移除的安裝目錄，並選擇是否清除本機使用者資料。"
  LangString QP_UN_OPT_SUMMARY_TITLE ${LANG_TRADCHINESE} "將要移除的程式位置"
  LangString QP_UN_OPT_SUMMARY_DESC ${LANG_TRADCHINESE} "解除安裝將會移除程式目錄、桌面捷徑與開始功能表項目。"
  LangString QP_UN_OPT_DATA_TITLE ${LANG_TRADCHINESE} "本機工作區資料"
  LangString QP_UN_OPT_DELETE_DATA ${LANG_TRADCHINESE} "同時刪除本機設定與範例資料（%APPDATA%\QueryPier）"
  LangString QP_UN_OPT_DATA_KEEP ${LANG_TRADCHINESE} "預設保留連線設定、分組、SSH 主機指紋與範例資料，日後重新安裝即可繼續使用。"
  LangString QP_UN_OPT_DATA_WARN ${LANG_TRADCHINESE} "注意：勾選後將永久刪除 %APPDATA%\QueryPier 下的所有連線設定、分組、主機指紋與範例資料，無法復原。"
  LangString QP_UN_FINISH_TITLE ${LANG_TRADCHINESE} "${PRODUCT_NAME} 已解除安裝"
  LangString QP_UN_FINISH_TEXT ${LANG_TRADCHINESE} "${PRODUCT_NAME} 已從您的電腦安全移除。$\r$\n$\r$\n您的本機設定與範例資料仍保留在 %APPDATA%\QueryPier 中。$\r$\n$\r$\n請按「完成」關閉精靈。"
  LangString QP_UN_FINISH_TEXT_PURGED ${LANG_TRADCHINESE} "${PRODUCT_NAME} 程式檔案與本機工作區資料已全部清除完成。$\r$\n$\r$\n感謝使用，請按「完成」關閉精靈。"
!macroend
